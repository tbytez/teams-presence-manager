use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: &'static str,
    pub version: Option<String>,
    pub message: Option<String>,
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
    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(error) => {
            tracing::warn!("Updater unavailable: {error}");
            return UpdateCheckResult {
                status: "error",
                version: None,
                message: Some(format!("Updater unavailable: {error}")),
            };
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
            let result = UpdateCheckResult {
                status: "error",
                version: None,
                message: Some(error.to_string()),
            };
            if user_initiated {
                emit_update_state(app, &result);
            }
            return result;
        }
    };

    let version = update.version.to_string();
    tracing::info!("Update v{version} available, downloading");
    let downloading = UpdateCheckResult {
        status: "downloading",
        version: Some(version.clone()),
        message: None,
    };
    emit_update_state(app, &downloading);
    send_notification(
        app,
        "Update available",
        &format!(
            "Teams Presence Manager v{version} is downloading and will install automatically."
        ),
    );

    let downloaded = update
        .download_and_install(
            |chunk_length, content_length| {
                tracing::debug!("Update download progress: {chunk_length} of {content_length:?}");
            },
            || tracing::info!("Update v{version} downloaded, installing"),
        )
        .await;

    match downloaded {
        Ok(()) => {
            let result = UpdateCheckResult {
                status: "installed",
                version: Some(version.clone()),
                message: None,
            };
            emit_update_state(app, &result);
            send_notification(
                app,
                "Update installed",
                &format!("v{version} installed — restarting Teams Presence Manager."),
            );
            // Give the notification a moment to flush before the process exits;
            // the new version launches automatically.
            std::thread::sleep(std::time::Duration::from_millis(800));
            app.restart();
        }
        Err(error) => {
            tracing::warn!("Update v{version} failed to install: {error}");
            let result = UpdateCheckResult {
                status: "error",
                version: Some(version),
                message: Some(error.to_string()),
            };
            emit_update_state(app, &result);
            if user_initiated {
                send_notification(app, "Update failed", &error.to_string());
            }
            result
        }
    }
}

/// Background update loop: first check shortly after launch, then every
/// four hours. Failures are logged but never interrupt presence automation.
pub async fn update_loop(app: AppHandle) {
    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    loop {
        check_and_update(&app, false).await;
        tokio::time::sleep(std::time::Duration::from_secs(4 * 60 * 60)).await;
    }
}
