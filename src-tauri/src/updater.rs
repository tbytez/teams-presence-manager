use std::sync::Mutex;

use chrono::{DateTime, Utc};
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};

use crate::countdown;
use crate::error::{AppError, Result};
use crate::portable;
use crate::state::AppState;
use crate::storage::{app_config_dir, load_json_file, save_json_file};

const RELEASES_API: &str =
    "https://api.github.com/repos/tbytez/teams-presence-manager/releases?per_page=50";
const DOWNLOAD_BASE: &str = "https://github.com/tbytez/teams-presence-manager/releases/download";
const HOLD_FILE: &str = "update-hold.json";
/// The first version that respects the update hold. Anything older would
/// reinstall the latest release a minute after starting, undoing the rollback.
const OLDEST_ROLLBACK: Version = Version::new(0, 2, 5);
/// The first version published as a signed portable update.
const OLDEST_PORTABLE_ROLLBACK: Version = Version::new(0, 2, 7);

/// Background checks, manual checks and rollbacks must not install at once.
static UPDATE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The version whose restart the user stopped. Not offered again on its own
/// until the app starts anew.
static POSTPONED: Mutex<Option<Version>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: &'static str,
    pub version: Option<String>,
    pub message: Option<String>,
}

impl UpdateCheckResult {
    fn error(version: Option<String>, message: String) -> Self {
        Self {
            status: "error",
            version,
            message: Some(message),
        }
    }
}

/// Written by a rollback: automatic updates skip every release up to and
/// including this version, so only something newer is installed on its own.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateHold {
    skip_through: Version,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousVersion {
    pub version: String,
    pub published_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackOptions {
    pub versions: Vec<PreviousVersion>,
    /// Set after a rollback: automatic updates resume above this version.
    pub held_version: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    published_at: Option<DateTime<Utc>>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
}

fn load_hold(current: &Version) -> Option<Version> {
    let hold: Option<UpdateHold> = app_config_dir()
        .and_then(|dir| load_json_file(&dir.join(HOLD_FILE)))
        .unwrap_or_else(|error| {
            tracing::warn!("Could not read the update hold: {error}");
            None
        });
    active_hold(hold.map(|hold| hold.skip_through), current)
}

/// Once the app is back at or above the held version, the hold is spent.
fn active_hold(hold: Option<Version>, current: &Version) -> Option<Version> {
    hold.filter(|held| held > current)
}

fn save_hold(skip_through: Option<&Version>) -> Result<()> {
    let path = app_config_dir()?.join(HOLD_FILE);
    match skip_through {
        Some(version) => save_json_file(
            &path,
            &UpdateHold {
                skip_through: version.clone(),
            },
        ),
        None => match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        },
    }
}

/// Automatic checks respect the hold; a check the user asked for does not.
fn should_update(
    current: &Version,
    latest: &Version,
    hold: Option<&Version>,
    user_initiated: bool,
) -> bool {
    latest > current && (user_initiated || hold.is_none_or(|held| latest > held))
}

fn oldest_rollback() -> Version {
    if portable::portable_executable().is_some() {
        OLDEST_PORTABLE_ROLLBACK
    } else {
        OLDEST_ROLLBACK
    }
}

/// A portable copy asks for the portable build; everything else keeps the
/// updater's own choice.
fn updater_builder(app: &AppHandle) -> UpdaterBuilder {
    let builder = app.updater_builder();
    if portable::portable_executable().is_some() {
        builder.target(portable::UPDATE_TARGET)
    } else {
        builder
    }
}

/// Releases that can be rolled back to, newest first.
fn rollback_candidates(
    releases: Vec<GithubRelease>,
    current: &Version,
    oldest: &Version,
) -> Vec<PreviousVersion> {
    let mut found: Vec<(Version, Option<DateTime<Utc>>)> = releases
        .into_iter()
        .filter(|release| !release.draft && !release.prerelease)
        .filter(|release| {
            release
                .assets
                .iter()
                .any(|asset| asset.name == "latest.json")
        })
        .filter_map(|release| {
            let version = Version::parse(release.tag_name.trim_start_matches('v')).ok()?;
            Some((version, release.published_at))
        })
        .filter(|(version, _)| version < current && version >= oldest)
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found
        .into_iter()
        .map(|(version, published_at)| PreviousVersion {
            version: version.to_string(),
            published_at,
        })
        .collect()
}

fn send_notification(app: &AppHandle, title: &str, body: &str) {
    if let Err(error) = app.notification().builder().title(title).body(body).show() {
        tracing::debug!("Could not show notification: {error}");
    }
}

fn emit_update_state(app: &AppHandle, result: &UpdateCheckResult) {
    if let Err(error) = app.emit("update-state", result) {
        tracing::debug!("Could not emit update state: {error}");
    }
}

/// Checks GitHub releases for a newer version. When one is found it is
/// downloaded, cryptographically verified against the bundled public key,
/// installed, and the app restarts into the new version.
///
/// `user_initiated` controls surfacing: background checks stay silent unless
/// an update exists, while manual checks always report the outcome.
pub async fn check_and_update(app: &AppHandle, user_initiated: bool) -> UpdateCheckResult {
    let _guard = UPDATE_LOCK.lock().await;
    let hold = load_hold(&app.package_info().version).max(POSTPONED.lock().unwrap().clone());
    let updater = match updater_builder(app)
        .version_comparator(move |current, release| {
            should_update(&current, &release.version, hold.as_ref(), user_initiated)
        })
        .build()
    {
        Ok(updater) => updater,
        Err(error) => {
            tracing::warn!("Updater unavailable: {error}");
            return UpdateCheckResult::error(None, format!("Updater unavailable: {error}"));
        }
    };

    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            let result = UpdateCheckResult {
                status: "up-to-date",
                version: None,
                message: None,
            };
            if user_initiated {
                emit_update_state(app, &result);
            }
            return result;
        }
        Err(error) => {
            tracing::warn!("Update check failed: {error}");
            let result = UpdateCheckResult::error(None, error.to_string());
            if user_initiated {
                emit_update_state(app, &result);
            }
            return result;
        }
    };

    let version = update.version.to_string();
    tracing::info!("Update v{version} available, downloading");
    let result = download_and_install(app, &update, true, || Ok(())).await;
    if result.status == "postponed" {
        *POSTPONED.lock().unwrap() = Version::parse(&version).ok();
    }
    if user_initiated && let Some(message) = &result.message {
        send_notification(app, "Update failed", message);
    }
    result
}

/// Download, verify and install `update`, then restart. Only returns when
/// something failed or the user stopped the countdown. `before_install` runs
/// last: on Windows the installer ends this process, so nothing can follow it.
async fn download_and_install(
    app: &AppHandle,
    update: &Update,
    count_down: bool,
    before_install: impl FnOnce() -> Result<()>,
) -> UpdateCheckResult {
    let version = update.version.to_string();
    let state = |status| UpdateCheckResult {
        status,
        version: Some(version.clone()),
        message: None,
    };
    emit_update_state(app, &state("downloading"));
    let outcome = async {
        let bytes = update
            .download(
                |chunk_length, content_length| {
                    tracing::debug!(
                        "Update download progress: {chunk_length} of {content_length:?}"
                    );
                },
                || tracing::info!("v{version} downloaded"),
            )
            .await
            .map_err(|error| error.to_string())?;
        if count_down {
            emit_update_state(app, &state("ready"));
            // Without a countdown there is no way to stop it, so do not go on.
            let proceed = countdown::confirm_restart(app, &version)
                .await
                .map_err(|error| format!("Could not show the restart countdown: {error}"))?;
            if !proceed {
                return Ok(false);
            }
        }
        before_install().map_err(|error| error.user_message())?;
        match portable::portable_executable() {
            Some(exe) => {
                portable::replace_executable(&exe, &bytes).map_err(|error| error.user_message())?
            }
            None => update.install(bytes).map_err(|error| error.to_string())?,
        }
        Ok(true)
    }
    .await;

    let result = match outcome {
        Ok(true) => {
            emit_update_state(app, &state("installed"));
            app.restart();
        }
        Ok(false) => {
            tracing::info!("The user stopped the restart into v{version}");
            state("postponed")
        }
        Err(message) => {
            tracing::warn!("v{version} failed to install: {message}");
            UpdateCheckResult::error(Some(version.clone()), message)
        }
    };
    emit_update_state(app, &result);
    result
}

/// Earlier releases the user can go back to, plus any hold from a rollback.
pub async fn rollback_options(app: &AppHandle) -> Result<RollbackOptions> {
    let current = &app.package_info().version;
    let http = app.state::<AppState>().http.clone();
    let releases: Vec<GithubRelease> = http
        .get(RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(RollbackOptions {
        versions: rollback_candidates(releases, current, &oldest_rollback()),
        held_version: load_hold(current).map(|version| version.to_string()),
    })
}

/// Install an earlier release and stop automatic updates from undoing it. The
/// download goes through the same signature check as a normal update.
pub async fn roll_back(app: &AppHandle, version: &str) -> Result<UpdateCheckResult> {
    let _guard = UPDATE_LOCK.lock().await;
    let current = app.package_info().version.clone();
    let target = Version::parse(version)
        .ok()
        .filter(|target| *target < current && *target >= oldest_rollback())
        .ok_or_else(|| AppError::InvalidInput(format!("Cannot roll back to '{version}'")))?;
    let endpoint = format!("{DOWNLOAD_BASE}/v{target}/latest.json")
        .parse()
        .map_err(|error| AppError::Internal(format!("Invalid release address: {error}")))?;
    let unavailable = |error: tauri_plugin_updater::Error| {
        AppError::Network(format!("Could not get v{target}: {error}"))
    };
    let expected = target.clone();
    let update = updater_builder(app)
        .endpoints(vec![endpoint])
        .map_err(unavailable)?
        .version_comparator(move |_, release| release.version == expected)
        .build()
        .map_err(unavailable)?
        .check()
        .await
        .map_err(unavailable)?
        .ok_or_else(|| AppError::Network(format!("v{target} is not available")))?;

    // Rolling back twice must keep skipping the newest version left behind.
    let previous_hold = load_hold(&current);
    let skip_through = previous_hold.clone().unwrap_or(current);
    let result = download_and_install(app, &update, false, || save_hold(Some(&skip_through))).await;
    if let Err(error) = save_hold(previous_hold.as_ref()) {
        tracing::warn!("Could not restore the update hold after a failed rollback: {error}");
    }
    Ok(result)
}

/// Background update loop: first check shortly after launch, then every
/// four hours. Failures are logged but never interrupt presence automation.
pub async fn update_loop(app: AppHandle) {
    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    // By now the process this update replaced has surely exited.
    if let Some(exe) = portable::portable_executable() {
        portable::remove_retired(&exe);
    }
    loop {
        check_and_update(&app, false).await;
        tokio::time::sleep(std::time::Duration::from_secs(4 * 60 * 60)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    #[test]
    fn a_rollback_sticks_until_something_newer_is_released() {
        let (current, hold) = (v("0.2.5"), v("0.2.6"));
        assert!(should_update(&current, &v("0.2.6"), None, false));
        assert!(!should_update(&current, &v("0.2.6"), Some(&hold), false));
        assert!(should_update(&current, &v("0.2.7"), Some(&hold), false));
        // Asking for updates explicitly goes back to the latest version.
        assert!(should_update(&current, &v("0.2.6"), Some(&hold), true));
        assert!(!should_update(&current, &v("0.2.5"), None, true));
    }

    #[test]
    fn hold_ends_once_the_app_catches_up() {
        assert_eq!(active_hold(Some(v("0.2.6")), &v("0.2.5")), Some(v("0.2.6")));
        assert_eq!(active_hold(Some(v("0.2.6")), &v("0.2.6")), None);
        assert_eq!(active_hold(None, &v("0.2.6")), None);
    }

    #[test]
    fn only_older_releases_that_respect_the_hold_are_offered() {
        let release = |tag: &str, draft: bool, asset: &str| GithubRelease {
            tag_name: tag.into(),
            draft,
            prerelease: false,
            published_at: None,
            assets: vec![GithubAsset { name: asset.into() }],
        };
        let versions: Vec<String> = rollback_candidates(
            vec![
                release("v0.2.10", false, "latest.json"),
                release("v0.2.5", false, "latest.json"),
                release("v0.2.9", false, "latest.json"),
                release("v0.2.8", true, "latest.json"),
                release("v0.2.7", false, "other.exe"),
                release("v0.2.4", false, "latest.json"),
                release("nightly", false, "latest.json"),
            ],
            &v("0.2.10"),
            &OLDEST_ROLLBACK,
        )
        .into_iter()
        .map(|previous| previous.version)
        .collect();
        assert_eq!(versions, ["0.2.9", "0.2.5"]);
    }
}
