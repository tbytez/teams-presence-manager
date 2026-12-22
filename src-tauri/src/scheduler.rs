use chrono::{
    DateTime, Datelike, Duration, LocalResult, NaiveDate, NaiveTime, TimeZone, Timelike, Utc,
};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::auth::get_valid_token;
use crate::error::{AppError, Result};
use crate::graph::{GraphClient, PresenceInfo};
use crate::prayer::compute_prayer_times;
use crate::settings::{
    AppSettings, FixedRule, PrayerAutomation, PresenceBackend, RUNTIME_FILE, VALID_DAYS,
    display_prayer, parse_timezone, presence_display, validate_presence_pair,
};
use crate::state::AppState;
use crate::storage::{app_config_dir, load_json_file, save_json_file};
use crate::teams_app::{self, TeamsStatus};
use crate::tray;

const SCHEDULER_TICK_SECONDS: u64 = 15;
const UPCOMING_DAYS: i64 = 3;
const FAILURE_NOTIFY_THRESHOLD: u32 = 3;
/// How often to look whether a busy user is free again. Without a usable log
/// this reads the Teams window, which can briefly un-minimize it, so it stays
/// well above the tick rate.
const BUSY_RECHECK_SECONDS: i64 = 60;
/// While waiting on the log's word alone, how often to check the window too,
/// so a status the log missed cannot hold a change back indefinitely.
const BUSY_CONFIRM_MINUTES: i64 = 15;
/// Hold key for handing presence back to Teams, as opposed to a window write.
const CLEANUP_HOLD_KEY: &str = "cleanup";

/// A change that is waiting because the user is busy on their own account.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BusyHold {
    /// Fingerprint of the waiting write, or `CLEANUP_HOLD_KEY`.
    pub key: String,
    pub availability: String,
    pub checked_at: DateTime<Utc>,
    /// Last time this was seen in the Teams window (or since the hold began).
    #[serde(default)]
    pub confirmed_at: DateTime<Utc>,
}

enum BusyCheck {
    /// The user is busy: leave their status alone.
    Hold(String),
    Free(PresenceInfo),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RuntimeState {
    /// Fingerprint of the last write: `key|availability|activity|message`.
    pub last_applied_key: Option<String>,
    pub last_applied_message: Option<String>,
    pub last_write_at: Option<DateTime<Utc>>,
    pub active_label: Option<String>,
    pub active_until: Option<DateTime<Utc>>,
    pub active_availability: Option<String>,
    #[serde(default)]
    pub live_availability: Option<String>,
    #[serde(default)]
    pub last_live_read: Option<DateTime<Utc>>,
    pub active_activity: Option<String>,
    pub last_error: Option<String>,
    pub last_error_at: Option<DateTime<Utc>>,
    pub last_tick_at: Option<DateTime<Utc>>,
    pub total_writes: u64,
    pub last_event: Option<String>,
    pub manual_override_until: Option<DateTime<Utc>>,
    /// Label shown while a manual/tray presence override is active.
    pub override_label: Option<String>,
    /// Automation is paused (no writes, no cleanup) while this is in the future.
    pub paused_until: Option<DateTime<Utc>>,
    /// Consecutive Microsoft Graph write failures since the last successful write.
    pub consecutive_failures: u32,
    /// Last error message already surfaced through an OS notification (dedupe key).
    pub last_notified_error: Option<String>,
    pub busy_hold: Option<BusyHold>,
}

#[derive(Debug, Clone)]
pub struct ScheduleWindow {
    pub key: String,
    pub label: String,
    pub kind: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub availability: String,
    pub activity: String,
    pub message_template: Option<String>,
    pub priority: i32,
    pub time_zone: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub key: String,
    pub label: String,
    pub kind: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub availability: String,
    pub activity: String,
    pub status_message: Option<String>,
    pub priority: i32,
    /// Id of the source fixed rule, when this window came from one.
    pub rule_id: Option<String>,
    /// Name of the source prayer automation, when this window came from one.
    pub prayer: Option<String>,
    /// Minutes after local midnight (in the window's own time zone) for calendar rendering.
    pub start_minutes: u32,
    pub end_minutes: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerSnapshot {
    pub enabled: bool,
    pub running: bool,
    pub last_tick_at: Option<DateTime<Utc>>,
    pub active_label: Option<String>,
    pub active_until: Option<DateTime<Utc>>,
    pub active_availability: Option<String>,
    pub active_activity: Option<String>,
    pub last_write_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub last_error_at: Option<DateTime<Utc>>,
    pub total_writes: u64,
    pub last_event: Option<String>,
    pub manual_override_until: Option<DateTime<Utc>>,
    pub paused_until: Option<DateTime<Utc>>,
    pub consecutive_failures: u32,
    pub next_windows: Vec<WindowInfo>,
}

/// Window keys are `fixed:<rule-id>:<date>` or `prayer:<prayer-name>:<date>`.
pub fn parse_window_source(key: &str) -> (Option<String>, Option<String>) {
    let mut parts = key.splitn(3, ':');
    match (parts.next(), parts.next()) {
        (Some("fixed"), Some(id)) => (Some(id.to_string()), None),
        (Some("prayer"), Some(name)) => (None, Some(name.to_string())),
        _ => (None, None),
    }
}

impl From<&ScheduleWindow> for WindowInfo {
    fn from(window: &ScheduleWindow) -> Self {
        let (rule_id, prayer) = parse_window_source(&window.key);
        let timezone = window.time_zone.parse::<Tz>().ok();
        let start_minutes = timezone
            .map(|tz| {
                let local = window.start.with_timezone(&tz);
                local.hour() * 60 + local.minute()
            })
            .unwrap_or(0);
        let duration = (window.end - window.start).num_minutes().max(0) as u32;
        Self {
            key: window.key.clone(),
            label: window.label.clone(),
            kind: window.kind.clone(),
            start: window.start,
            end: window.end,
            availability: window.availability.clone(),
            activity: window.activity.clone(),
            status_message: window.message_template.clone(),
            priority: window.priority,
            rule_id,
            prayer,
            start_minutes,
            end_minutes: start_minutes + duration,
        }
    }
}

pub fn load_runtime() -> Result<RuntimeState> {
    let path = app_config_dir()?.join(RUNTIME_FILE);
    Ok(load_json_file(&path)?.unwrap_or_default())
}

pub fn save_runtime(runtime: &RuntimeState) -> Result<()> {
    save_json_file(&app_config_dir()?.join(RUNTIME_FILE), runtime)
}

pub async fn scheduler_loop(app: AppHandle) {
    loop {
        scheduler_tick(&app).await;
        tokio::time::sleep(std::time::Duration::from_secs(SCHEDULER_TICK_SECONDS)).await;
    }
}

pub async fn scheduler_tick(app: &AppHandle) {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let now = Utc::now();
    let mut runtime = runtime_snapshot(&state);
    runtime.last_tick_at = Some(now);

    // Retrying against the Teams app opens its menu, so failed attempts back off
    // instead of repeating on every tick.
    let backing_off = teams_app_backing_off(&settings, &runtime, now);

    if !settings.scheduler_enabled {
        runtime.manual_override_until = None;
        runtime.override_label = None;
        runtime.paused_until = None;
        if runtime.last_applied_key.is_some() {
            if backing_off {
                commit_runtime(app, &state, &settings, runtime);
                return;
            }
            match cleanup_unless_busy(app, &settings, &mut runtime, now, None).await {
                Ok(true) => set_runtime_event(
                    &mut runtime,
                    "Scheduler disabled; cleared this app's Teams presence session".into(),
                ),
                Ok(false) => {}
                Err(error) => record_write_failure(app, &mut runtime, &error),
            }
        } else {
            runtime.busy_hold = None;
            clear_active_metadata(&mut runtime);
            runtime.last_error = None;
            runtime.last_error_at = None;
        }
        commit_runtime(app, &state, &settings, runtime);
        return;
    }

    // Expire finished pause/override windows; this is bookkeeping only, no writes.
    if runtime.paused_until.is_some_and(|until| until <= now) {
        runtime.paused_until = None;
        set_runtime_event(&mut runtime, "Pause ended; automation resumed".into());
    }
    if runtime
        .manual_override_until
        .is_some_and(|until| until <= now)
    {
        runtime.manual_override_until = None;
        runtime.override_label = None;
    }

    // Paused: freeze automation entirely — no writes and no cleanup — so the
    // currently published presence stays exactly as the user left it.
    if runtime.paused_until.is_some_and(|until| until > now) {
        commit_runtime(app, &state, &settings, runtime);
        return;
    }

    if runtime
        .manual_override_until
        .is_some_and(|until| until > now)
    {
        runtime.active_label = Some(
            runtime
                .override_label
                .clone()
                .unwrap_or_else(|| "Manual presence test".to_string()),
        );
        runtime.active_until = runtime.manual_override_until;
        runtime.last_error = None;
        runtime.last_error_at = None;
        commit_runtime(app, &state, &settings, runtime);
        return;
    }

    // Reflect what Teams actually shows in the tray, at most once a minute —
    // without a usable log the read can briefly un-minimize the Teams window.
    let mut fresh_read = None;
    if settings.presence_backend == PresenceBackend::TeamsApp
        && runtime
            .last_live_read
            .is_none_or(|at| now - at >= Duration::minutes(1))
    {
        if let Ok(read) = teams_app::read_presence().await {
            runtime.live_availability = read.0.availability.clone();
            fresh_read = Some(read);
        }
        runtime.last_live_read = Some(now);
    }

    let desired = match active_window(&settings, now) {
        Ok(active) => active.or_else(|| outside_schedule_window(&settings, now)),
        Err(error) => {
            set_runtime_error(&mut runtime, error.user_message());
            commit_runtime(app, &state, &settings, runtime);
            return;
        }
    };

    let Some(window) = desired else {
        if backing_off && runtime.last_applied_key.is_some() {
            commit_runtime(app, &state, &settings, runtime);
            return;
        }
        match cleanup_unless_busy(app, &settings, &mut runtime, now, fresh_read).await {
            Ok(_) => {
                clear_active_metadata(&mut runtime);
                runtime.last_error = None;
                runtime.last_error_at = None;
            }
            Err(error) => record_write_failure(app, &mut runtime, &error),
        }
        commit_runtime(app, &state, &settings, runtime);
        return;
    };

    let message = render_message(window.message_template.as_deref(), &window);
    let fingerprint = format!(
        "{}|{}|{}|{}",
        window.key,
        window.availability,
        window.activity,
        message.clone().unwrap_or_default()
    );
    // A status picked in the Teams app does not expire within minutes like a
    // Graph session, so it is written once per window and never re-asserted.
    let refresh_due = settings.presence_backend == PresenceBackend::Graph
        && runtime.last_write_at.is_none_or(|written_at| {
            now - written_at >= Duration::seconds(settings.refresh_seconds as i64)
        });
    let changed = runtime.last_applied_key.as_deref() != Some(fingerprint.as_str());

    runtime.active_label = Some(window.label.clone());
    runtime.active_until = Some(window.end);
    runtime.active_availability = Some(window.availability.clone());
    runtime.active_activity = Some(window.activity.clone());

    if !changed {
        runtime.busy_hold = None;
    }
    if !changed && !refresh_due {
        runtime.last_error = None;
        runtime.last_error_at = None;
        commit_runtime(app, &state, &settings, runtime);
        return;
    }

    if backing_off {
        commit_runtime(app, &state, &settings, runtime);
        return;
    }

    // Never replace a busy status the user (or a call) set: the change waits
    // until they are free, and is dropped if its window ends first. Refreshes
    // only extend this app's own Graph session, so they need no check.
    let mut live = None;
    if changed {
        match check_busy(app, &settings, &mut runtime, &fingerprint, now, fresh_read).await {
            Ok(BusyCheck::Hold(availability)) => {
                runtime.active_label =
                    Some(format!("{} (waiting until you're free)", window.label));
                runtime.active_activity = Some(availability.clone());
                runtime.active_availability = Some(availability);
                runtime.last_error = None;
                runtime.last_error_at = None;
                commit_runtime(app, &state, &settings, runtime);
                return;
            }
            Ok(BusyCheck::Free(info)) => live = info.availability,
            Err(error) => {
                record_write_failure(app, &mut runtime, &error);
                commit_runtime(app, &state, &settings, runtime);
                return;
            }
        }
    }

    match apply_window_presence(
        app,
        &settings,
        &window,
        message,
        &fingerprint,
        live.as_deref(),
        &mut runtime,
    )
    .await
    {
        Ok(()) => {
            if runtime.consecutive_failures >= FAILURE_NOTIFY_THRESHOLD {
                send_notification(
                    app,
                    "Presence writes recovered",
                    "Your Teams status is being updated again.",
                );
            }
            runtime.consecutive_failures = 0;
            runtime.last_notified_error = None;
            runtime.last_error = None;
            runtime.last_error_at = None;
            if changed {
                let end_local = window.end.with_timezone(&chrono::Local).format("%H:%M");
                send_notification(
                    app,
                    "Presence applied",
                    &format!(
                        "{} — {} until {end_local}",
                        window.label,
                        presence_display(&window.availability, &window.activity),
                    ),
                );
            }
        }
        Err(error) => record_write_failure(app, &mut runtime, &error),
    }
    commit_runtime(app, &state, &settings, runtime);
}

fn send_notification(app: &AppHandle, title: &str, body: &str) {
    if let Err(error) = app.notification().builder().title(title).body(body).show() {
        tracing::debug!("Could not show notification: {error}");
    }
}

fn record_write_failure(app: &AppHandle, runtime: &mut RuntimeState, error: &AppError) {
    runtime.consecutive_failures += 1;
    let message = error.user_message();
    set_runtime_error(runtime, message.clone());
    if matches!(error, AppError::Auth(_)) {
        // Authentication failures never fix themselves; alert once per distinct cause.
        if runtime.last_notified_error.as_deref() != Some(message.as_str()) {
            send_notification(
                app,
                "Microsoft sign-in expired",
                "Presence automation cannot reach Microsoft Graph. Open Teams Presence Manager and sign in again.",
            );
            runtime.last_notified_error = Some(message);
        }
    } else if runtime.consecutive_failures == FAILURE_NOTIFY_THRESHOLD {
        send_notification(
            app,
            "Presence writes failing",
            &format!("3 attempts in a row failed; retrying automatically. {message}"),
        );
    }
}

fn teams_app_backing_off(
    settings: &AppSettings,
    runtime: &RuntimeState,
    now: DateTime<Utc>,
) -> bool {
    settings.presence_backend == PresenceBackend::TeamsApp
        && runtime.consecutive_failures > 0
        && runtime.last_error_at.is_some_and(|failed_at| {
            now - failed_at < Duration::minutes(i64::from(runtime.consecutive_failures.min(5)))
        })
}

/// Whether Teams shows a busy status this app did not set itself.
fn user_is_busy(settings: &AppSettings, runtime: &RuntimeState, live: &PresenceInfo) -> bool {
    let availability = live.availability.as_deref().unwrap_or_default();
    if !matches!(availability, "Busy" | "BusyIdle" | "DoNotDisturb") {
        return false;
    }
    let mut applied = runtime
        .last_applied_key
        .as_deref()
        .unwrap_or_default()
        .split('|')
        .skip(1);
    let (applied_availability, applied_activity) = (applied.next(), applied.next());
    // The Teams menu only sets the plain status, so a specific activity there
    // always comes from a real call or meeting. Graph echoes what was written.
    let own_activity = match settings.presence_backend {
        PresenceBackend::TeamsApp => applied_availability,
        PresenceBackend::Graph => applied_activity,
    };
    !(applied_availability == Some(availability) && own_activity == live.activity.as_deref())
}

/// Decide whether the change identified by `key` has to wait for the user.
async fn check_busy(
    app: &AppHandle,
    settings: &AppSettings,
    runtime: &mut RuntimeState,
    key: &str,
    now: DateTime<Utc>,
    fresh_read: Option<(PresenceInfo, bool)>,
) -> Result<BusyCheck> {
    if fresh_read.is_none()
        && let Some(hold) = &runtime.busy_hold
        && hold.key == key
        && now - hold.checked_at < Duration::seconds(BUSY_RECHECK_SECONDS)
    {
        return Ok(BusyCheck::Hold(hold.availability.clone()));
    }
    let held_since_confirmed = runtime
        .busy_hold
        .as_ref()
        .filter(|hold| hold.key == key)
        .map(|hold| hold.confirmed_at);
    let confirm_due =
        held_since_confirmed.is_some_and(|at| now - at >= Duration::minutes(BUSY_CONFIRM_MINUTES));
    // An unreadable status is an error, not permission to overwrite it.
    let (live, from_window) = match fresh_read {
        Some(read) => read,
        None if settings.presence_backend == PresenceBackend::TeamsApp => {
            teams_app::read_presence().await?
        }
        None => {
            let client = graph_client_for_app(app, settings).await?;
            (client.presence().await?, true)
        }
    };
    // The log is good enough to keep waiting, but not to overwrite a status:
    // the write opens the window anyway, so look there first.
    let (live, confirmed) =
        if from_window || (user_is_busy(settings, runtime, &live) && !confirm_due) {
            (live, from_window)
        } else {
            (teams_app::read_window_presence().await?, true)
        };
    if settings.presence_backend == PresenceBackend::TeamsApp {
        runtime.live_availability = live.availability.clone();
        runtime.last_live_read = Some(now);
    }
    if !user_is_busy(settings, runtime, &live) {
        runtime.busy_hold = None;
        return Ok(BusyCheck::Free(live));
    }
    let availability = live.availability.unwrap_or_default();
    if runtime
        .busy_hold
        .as_ref()
        .is_none_or(|hold| hold.key != key)
    {
        set_runtime_event(
            runtime,
            "You are busy in Teams; the next change waits until you are free".into(),
        );
    }
    runtime.busy_hold = Some(BusyHold {
        key: key.to_string(),
        availability: availability.clone(),
        checked_at: now,
        confirmed_at: held_since_confirmed.filter(|_| !confirmed).unwrap_or(now),
    });
    Ok(BusyCheck::Hold(availability))
}

/// Clean up after a window, unless that would reset a status the user set.
/// Returns false while waiting. Clearing a Graph session never touches the
/// user's own status, so only the Teams app has to wait.
async fn cleanup_unless_busy(
    app: &AppHandle,
    settings: &AppSettings,
    runtime: &mut RuntimeState,
    now: DateTime<Utc>,
    fresh_read: Option<(PresenceInfo, bool)>,
) -> Result<bool> {
    let has_changes = runtime.last_applied_key.is_some() || runtime.last_applied_message.is_some();
    if has_changes
        && settings.presence_backend == PresenceBackend::TeamsApp
        && let BusyCheck::Hold(_) =
            check_busy(app, settings, runtime, CLEANUP_HOLD_KEY, now, fresh_read).await?
    {
        return Ok(false);
    }
    cleanup_applied_presence(app, settings, runtime).await?;
    runtime.busy_hold = None;
    Ok(true)
}

async fn apply_window_presence(
    app: &AppHandle,
    settings: &AppSettings,
    window: &ScheduleWindow,
    message: Option<String>,
    fingerprint: &str,
    live_availability: Option<&str>,
    runtime: &mut RuntimeState,
) -> Result<()> {
    // Claim the status before writing it: if a later step fails, the retry must
    // recognize a Busy it already set as its own instead of waiting on it.
    let claim = format!("partial|{}|{}|", window.availability, window.activity);
    if settings.presence_backend == PresenceBackend::TeamsApp {
        // Re-writing a status Teams already shows only flickers the menu.
        if live_availability != Some(window.availability.as_str()) {
            runtime.last_applied_key = Some(claim);
            teams_app::set_status(TeamsStatus::from_availability(&window.availability)?).await?;
        }
        if let Some(message) = &message {
            if runtime.last_applied_message.as_ref() != Some(message) {
                teams_app::set_status_message(Some(message), settings.show_message_when_messaged)
                    .await?;
            }
        } else if runtime.last_applied_message.is_some() {
            teams_app::set_status_message(None, false).await?;
        }
        runtime.last_applied_key = Some(fingerprint.to_string());
        runtime.last_applied_message = message;
        runtime.last_write_at = Some(Utc::now());
        runtime.total_writes += 1;
        set_runtime_event(runtime, format!("Applied {}", window.label));
        return Ok(());
    }
    let client = graph_client_for_app(app, settings).await?;
    let expiration = expiration_duration(window.end, Utc::now());
    let session_id = presence_session_id(settings, &client);
    runtime.last_applied_key = Some(claim);
    client
        .set_presence(
            &session_id,
            &window.availability,
            &window.activity,
            &expiration,
        )
        .await?;

    if let Some(message) = &message {
        if runtime.last_applied_message.as_ref() != Some(message) {
            client.set_status_message(message, Some(window.end)).await?;
        }
    } else if runtime.last_applied_message.is_some() {
        client.clear_status_message().await?;
    }

    runtime.last_applied_key = Some(fingerprint.to_string());
    runtime.last_applied_message = message;
    runtime.last_write_at = Some(Utc::now());
    runtime.total_writes += 1;
    set_runtime_event(runtime, format!("Applied {}", window.label));
    Ok(())
}

pub async fn cleanup_applied_presence(
    app: &AppHandle,
    settings: &AppSettings,
    runtime: &mut RuntimeState,
) -> Result<()> {
    if runtime.last_applied_key.is_none() && runtime.last_applied_message.is_none() {
        return Ok(());
    }
    clear_published_presence(app, settings, runtime.last_applied_message.is_some()).await?;
    runtime.last_applied_key = None;
    runtime.last_applied_message = None;
    runtime.last_write_at = None;
    runtime.consecutive_failures = 0;
    set_runtime_event(runtime, "Cleared the presence set by this app".into());
    Ok(())
}

/// Hand presence back to Teams through whichever backend published it.
pub async fn clear_published_presence(
    app: &AppHandle,
    settings: &AppSettings,
    clear_message: bool,
) -> Result<()> {
    if settings.presence_backend == PresenceBackend::TeamsApp {
        teams_app::set_status(TeamsStatus::Reset).await?;
        if clear_message {
            teams_app::set_status_message(None, false).await?;
        }
        return Ok(());
    }
    let client = graph_client_for_app(app, settings).await?;
    let session_id = presence_session_id(settings, &client);
    client.clear_presence(&session_id).await?;
    if clear_message {
        client.clear_status_message().await?;
    }
    Ok(())
}

pub fn presence_session_id(settings: &AppSettings, client: &GraphClient) -> String {
    if let Some(client_id) = client
        .token_client_id()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        client_id.to_string()
    } else {
        settings.effective_client_id()
    }
}

pub async fn graph_client_for_app(app: &AppHandle, settings: &AppSettings) -> Result<GraphClient> {
    let state = app.state::<AppState>();
    let _guard = state.auth_lock.lock().await;
    let token = get_valid_token(&state.http, settings).await?;
    Ok(GraphClient::new(state.http.clone(), token))
}

pub fn snapshot(settings: &AppSettings, runtime: &RuntimeState) -> SchedulerSnapshot {
    let now = Utc::now();
    let next_windows = upcoming_windows(settings, now, UPCOMING_DAYS)
        .unwrap_or_default()
        .into_iter()
        .take(8)
        .map(|window| WindowInfo::from(&window))
        .collect();
    SchedulerSnapshot {
        enabled: settings.scheduler_enabled,
        running: true,
        last_tick_at: runtime.last_tick_at,
        active_label: runtime.active_label.clone(),
        active_until: runtime.active_until,
        active_availability: runtime.active_availability.clone(),
        active_activity: runtime.active_activity.clone(),
        last_write_at: runtime.last_write_at,
        last_error: runtime.last_error.clone(),
        last_error_at: runtime.last_error_at,
        total_writes: runtime.total_writes,
        last_event: runtime.last_event.clone(),
        manual_override_until: runtime.manual_override_until,
        paused_until: runtime.paused_until,
        consecutive_failures: runtime.consecutive_failures,
        next_windows,
    }
}

pub fn active_window(settings: &AppSettings, now: DateTime<Utc>) -> Result<Option<ScheduleWindow>> {
    let mut windows = Vec::new();
    let timezone = parse_timezone(&settings.time_zone)?;
    let local_today = now.with_timezone(&timezone).date_naive();
    for offset in -1..=1 {
        let date = local_today + Duration::days(offset);
        windows.extend(windows_for_date(settings, date)?);
    }
    let mut active: Vec<ScheduleWindow> = windows
        .into_iter()
        .filter(|window| window.start <= now && now < window.end)
        .collect();
    active.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then_with(|| b.start.cmp(&a.start))
    });
    Ok(active.into_iter().next())
}

pub fn upcoming_windows(
    settings: &AppSettings,
    now: DateTime<Utc>,
    days: i64,
) -> Result<Vec<ScheduleWindow>> {
    let timezone = parse_timezone(&settings.time_zone)?;
    let local_today = now.with_timezone(&timezone).date_naive();
    let mut windows = Vec::new();
    for offset in 0..days.max(1) {
        windows.extend(windows_for_date(
            settings,
            local_today + Duration::days(offset),
        )?);
    }
    windows.retain(|window| window.start > now);
    windows.sort_by_key(|window| window.start);
    Ok(windows)
}

pub fn windows_for_date(settings: &AppSettings, date: NaiveDate) -> Result<Vec<ScheduleWindow>> {
    let mut windows = Vec::new();
    let timezone = parse_timezone(&settings.time_zone)?;
    for rule in &settings.fixed_rules {
        if rule.enabled
            && let Some(window) = fixed_window_for_date(rule, date, timezone, &settings.time_zone)?
        {
            windows.push(window);
        }
    }

    if settings.prayer.enabled {
        let times = compute_prayer_times(date, &settings.prayer)?;
        for automation in &settings.prayer.prayers {
            if !automation.enabled {
                continue;
            }
            if let Some(time) = times.times.get(&automation.prayer) {
                windows.push(prayer_window(automation, *time, date));
            }
        }
    }
    Ok(windows)
}

fn fixed_window_for_date(
    rule: &FixedRule,
    date: NaiveDate,
    timezone: Tz,
    timezone_name: &str,
) -> Result<Option<ScheduleWindow>> {
    if let Some(specific_date) = &rule.date {
        let specific_date = NaiveDate::parse_from_str(specific_date, "%Y-%m-%d").map_err(|_| {
            AppError::InvalidInput(format!(
                "'{}' specific date must use YYYY-MM-DD format",
                rule.name
            ))
        })?;
        if specific_date != date {
            return Ok(None);
        }
    } else {
        let day_key = VALID_DAYS[date.weekday().num_days_from_monday() as usize];
        if !rule.days.iter().any(|day| day == day_key) {
            return Ok(None);
        }
    }
    let start_time = NaiveTime::parse_from_str(&rule.start_time, "%H:%M").map_err(|_| {
        AppError::InvalidInput(format!("'{}' start time must use HH:MM format", rule.name))
    })?;
    let naive = date.and_time(start_time);
    let Some(start_local) = resolve_local_datetime(timezone, naive) else {
        return Ok(None);
    };
    let start = start_local.with_timezone(&Utc);
    let end = start + Duration::minutes(i64::from(rule.duration_minutes));
    validate_presence_pair(&rule.availability, &rule.activity)?;
    Ok(Some(ScheduleWindow {
        key: format!("fixed:{}:{}", rule.id, date.format("%Y-%m-%d")),
        label: rule.name.clone(),
        kind: "fixed".to_string(),
        start,
        end,
        availability: rule.availability.clone(),
        activity: rule.activity.clone(),
        message_template: rule.status_message.clone(),
        priority: rule.priority,
        time_zone: timezone_name.to_string(),
    }))
}

fn prayer_window(
    automation: &PrayerAutomation,
    prayer_time: DateTime<Tz>,
    date: NaiveDate,
) -> ScheduleWindow {
    let timezone = prayer_time.timezone();
    let start_local = prayer_time + Duration::minutes(i64::from(automation.offset_minutes));
    let start = start_local.with_timezone(&Utc);
    let end = start + Duration::minutes(i64::from(automation.duration_minutes));
    let display = display_prayer(&automation.prayer);
    ScheduleWindow {
        key: format!("prayer:{}:{}", automation.prayer, date.format("%Y-%m-%d")),
        label: format!("{display} prayer"),
        kind: "prayer".to_string(),
        start,
        end,
        availability: automation.availability.clone(),
        activity: automation.activity.clone(),
        message_template: automation.status_message.clone(),
        priority: automation.priority,
        time_zone: timezone.name().to_string(),
    }
}

fn resolve_local_datetime(timezone: Tz, naive: chrono::NaiveDateTime) -> Option<DateTime<Tz>> {
    match timezone.from_local_datetime(&naive) {
        LocalResult::Single(value) => Some(value),
        LocalResult::Ambiguous(first, _) => Some(first),
        LocalResult::None => {
            for minutes in 1..=120 {
                if let LocalResult::Single(value) | LocalResult::Ambiguous(value, _) =
                    timezone.from_local_datetime(&(naive + Duration::minutes(minutes)))
                {
                    return Some(value);
                }
            }
            None
        }
    }
}

fn outside_schedule_window(settings: &AppSettings, now: DateTime<Utc>) -> Option<ScheduleWindow> {
    if settings.outside_schedule_action != "set" {
        return None;
    }
    validate_presence_pair(&settings.outside_availability, &settings.outside_activity).ok()?;
    Some(ScheduleWindow {
        key: "outside-schedule".to_string(),
        label: "Outside scheduled windows".to_string(),
        kind: "outside".to_string(),
        start: now,
        end: now + Duration::hours(4),
        availability: settings.outside_availability.clone(),
        activity: settings.outside_activity.clone(),
        message_template: None,
        priority: -100,
        time_zone: settings.time_zone.clone(),
    })
}

fn render_message(template: Option<&str>, window: &ScheduleWindow) -> Option<String> {
    let template = template?.trim();
    if template.is_empty() {
        return None;
    }
    let timezone = window.time_zone.parse::<Tz>().ok()?;
    let start_local = window.start.with_timezone(&timezone).format("%H:%M");
    let end_local = window.end.with_timezone(&timezone).format("%H:%M");
    let prayer_name = window
        .label
        .strip_suffix(" prayer")
        .unwrap_or(&window.label)
        .to_string();
    let rendered = template
        .replace("{prayer}", &prayer_name)
        .replace("{rule}", &window.label)
        .replace("{time}", &start_local.to_string())
        .replace("{end}", &end_local.to_string());
    Some(rendered)
}

pub fn expiration_duration(end: DateTime<Utc>, now: DateTime<Utc>) -> String {
    let remaining_seconds = (end - now).num_seconds().max(0);
    let minutes = ((remaining_seconds + 59) / 60).clamp(5, 240);
    let hours = minutes / 60;
    let remaining_minutes = minutes % 60;
    match (hours, remaining_minutes) {
        (0, minutes) => format!("PT{minutes}M"),
        (hours, 0) => format!("PT{hours}H"),
        (hours, minutes) => format!("PT{hours}H{minutes}M"),
    }
}

fn runtime_snapshot(state: &tauri::State<'_, AppState>) -> RuntimeState {
    state.runtime.lock().unwrap().clone()
}

fn commit_runtime(
    app: &AppHandle,
    state: &tauri::State<'_, AppState>,
    settings: &AppSettings,
    runtime: RuntimeState,
) {
    let changed = {
        let mut guard = state.runtime.lock().unwrap();
        if *guard == runtime {
            false
        } else {
            *guard = runtime.clone();
            true
        }
    };
    if changed && let Err(error) = save_runtime(&runtime) {
        tracing::warn!("Could not persist scheduler runtime: {error}");
    }
    let payload = snapshot(settings, &runtime);
    if let Err(error) = app.emit("scheduler-updated", payload) {
        tracing::debug!("Could not emit scheduler update: {error}");
    }
    tray::refresh_tray(app);
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PauseMode {
    ThirtyMinutes,
    OneHour,
    NextWindow,
    Tomorrow,
}

impl PauseMode {
    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "30m" | "thirty_minutes" => Ok(Self::ThirtyMinutes),
            "1h" | "one_hour" => Ok(Self::OneHour),
            "next_window" => Ok(Self::NextWindow),
            "tomorrow" => Ok(Self::Tomorrow),
            other => Err(AppError::InvalidInput(format!(
                "Unknown pause mode '{other}'. Use 30m, 1h, next_window, or tomorrow"
            ))),
        }
    }
}

fn pause_deadline(
    settings: &AppSettings,
    mode: PauseMode,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>> {
    match mode {
        PauseMode::ThirtyMinutes => Ok(now + Duration::minutes(30)),
        PauseMode::OneHour => Ok(now + Duration::hours(1)),
        PauseMode::Tomorrow => next_local_midnight(settings, now),
        PauseMode::NextWindow => {
            match upcoming_windows(settings, now, 7)?.into_iter().next() {
                Some(window) => Ok(window.start),
                // No window in the next week: fall back to the start of tomorrow.
                None => next_local_midnight(settings, now),
            }
        }
    }
}

fn next_local_midnight(settings: &AppSettings, now: DateTime<Utc>) -> Result<DateTime<Utc>> {
    let timezone = parse_timezone(&settings.time_zone)?;
    let tomorrow = now.with_timezone(&timezone).date_naive() + Duration::days(1);
    let naive = tomorrow
        .and_hms_opt(0, 0, 0)
        .expect("midnight is always a valid time");
    resolve_local_datetime(timezone, naive)
        .map(|local| local.with_timezone(&Utc))
        .ok_or_else(|| AppError::Internal("Could not resolve local midnight".into()))
}

/// Pause all automatic presence writes until the computed deadline. The
/// currently published presence is left untouched.
pub fn pause(app: &AppHandle, mode: PauseMode) -> Result<DateTime<Utc>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let until = pause_deadline(&settings, mode, Utc::now())?;
    let mut runtime = runtime_snapshot(&state);
    runtime.paused_until = Some(until);
    let local = until.with_timezone(&chrono::Local).format("%a %H:%M");
    set_runtime_event(&mut runtime, format!("Automation paused until {local}"));
    commit_runtime(app, &state, &settings, runtime);
    Ok(until)
}

/// Resume automatic presence scheduling immediately.
pub fn resume(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let mut runtime = runtime_snapshot(&state);
    if runtime.paused_until.is_some() {
        runtime.paused_until = None;
        set_runtime_event(&mut runtime, "Automation resumed".into());
        commit_runtime(app, &state, &settings, runtime);
    }
    Ok(())
}

/// Apply a user-initiated presence (dashboard test or tray quick action) and
/// hold it for `duration_minutes`, pausing the scheduler meanwhile. Write
/// failures are recorded in the runtime so the tray and dashboard can surface
/// them even when no one is watching the window.
pub async fn apply_manual_presence(
    app: &AppHandle,
    availability: &str,
    activity: &str,
    duration_minutes: u32,
    status_message: Option<String>,
    label: &str,
) -> Result<DateTime<Utc>> {
    validate_presence_pair(availability, activity)?;
    if !(5..=240).contains(&duration_minutes) {
        return Err(AppError::InvalidInput(
            "Manual presence duration must be between 5 and 240 minutes".into(),
        ));
    }
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let now = Utc::now();
    let end = now + Duration::minutes(i64::from(duration_minutes));
    let uses_teams_app = settings.presence_backend == PresenceBackend::TeamsApp;
    let manual_message = status_message
        .as_deref()
        .map(str::trim)
        .filter(|message| !message.is_empty())
        .map(str::to_string);
    let write = async {
        if uses_teams_app {
            teams_app::set_status(TeamsStatus::from_availability(availability)?).await?;
            if let Some(message) = manual_message.as_deref() {
                teams_app::set_status_message(Some(message), settings.show_message_when_messaged)
                    .await?;
            }
            return Ok(None);
        }
        let client = graph_client_for_app(app, &settings).await?;
        let session_id = presence_session_id(&settings, &client);
        client
            .set_presence(
                &session_id,
                availability,
                activity,
                &expiration_duration(end, now),
            )
            .await?;
        Ok(Some(client))
    };
    let client = match write.await {
        Ok(client) => client,
        Err(error) => {
            let mut runtime = runtime_snapshot(&state);
            record_write_failure(app, &mut runtime, &error);
            commit_runtime(app, &state, &settings, runtime);
            return Err(error);
        }
    };
    let status_result = match (&client, manual_message.as_deref()) {
        (Some(client), Some(message)) => client.set_status_message(message, Some(end)).await,
        _ => Ok(()),
    };

    let mut runtime = runtime_snapshot(&state);
    runtime.manual_override_until = Some(end);
    runtime.busy_hold = None;
    if uses_teams_app {
        // Nothing expires on its own here: mark the status as ours so the
        // scheduler replaces or resets it once the override ends.
        runtime.last_applied_key = Some(format!("manual|{availability}|{activity}|"));
    }
    runtime.override_label = Some(label.to_string());
    runtime.active_label = Some(label.to_string());
    runtime.active_until = Some(end);
    runtime.active_availability = Some(availability.to_string());
    runtime.active_activity = Some(activity.to_string());
    if status_result.is_ok() && manual_message.is_some() {
        runtime.last_applied_message = manual_message.clone();
    }
    runtime.last_write_at = Some(Utc::now());
    runtime.total_writes += 1;
    runtime.last_event = Some(format!("{label} applied"));
    runtime.last_error = None;
    runtime.last_error_at = None;
    // A successful manual write proves connectivity and credentials are fine.
    runtime.consecutive_failures = 0;
    runtime.last_notified_error = None;
    commit_runtime(app, &state, &settings, runtime);
    if let Err(error) = status_result {
        return Err(AppError::Internal(format!(
            "Presence was applied, but the status message could not be set: {}",
            error.user_message()
        )));
    }
    Ok(end)
}

fn set_runtime_error(runtime: &mut RuntimeState, message: String) {
    runtime.last_error = Some(message.clone());
    runtime.last_error_at = Some(Utc::now());
    runtime.last_event = Some(message);
}

fn set_runtime_event(runtime: &mut RuntimeState, message: String) {
    runtime.last_event = Some(message);
}

fn clear_active_metadata(runtime: &mut RuntimeState) {
    runtime.active_label = None;
    runtime.active_until = None;
    runtime.active_availability = None;
    runtime.active_activity = None;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{PrayerAutomation, PrayerSettings};

    #[test]
    fn teams_app_failures_back_off_but_graph_failures_do_not() {
        let now = Utc::now();
        let mut settings = AppSettings {
            presence_backend: PresenceBackend::TeamsApp,
            ..AppSettings::default()
        };
        let runtime = RuntimeState {
            consecutive_failures: 2,
            last_error_at: Some(now - Duration::seconds(90)),
            ..RuntimeState::default()
        };
        assert!(teams_app_backing_off(&settings, &runtime, now));
        assert!(!teams_app_backing_off(
            &settings,
            &runtime,
            now + Duration::seconds(31)
        ));
        settings.presence_backend = PresenceBackend::Graph;
        assert!(!teams_app_backing_off(&settings, &runtime, now));
    }

    fn busy(backend: PresenceBackend, applied: Option<&str>, live: (&str, &str)) -> bool {
        let settings = AppSettings {
            presence_backend: backend,
            ..AppSettings::default()
        };
        let runtime = RuntimeState {
            last_applied_key: applied.map(str::to_string),
            ..RuntimeState::default()
        };
        let info = PresenceInfo {
            id: None,
            availability: Some(live.0.into()),
            activity: Some(live.1.into()),
            status_message: None,
        };
        user_is_busy(&settings, &runtime, &info)
    }

    #[test]
    fn busy_user_is_never_overwritten() {
        use PresenceBackend::{Graph, TeamsApp};
        let brb = Some("prayer:asr:2026-12-22|BeRightBack|BeRightBack|Back soon");
        for applied in [None, brb] {
            assert!(busy(TeamsApp, applied, ("Busy", "Busy")));
            assert!(busy(TeamsApp, applied, ("Busy", "InACall")));
            assert!(busy(TeamsApp, applied, ("DoNotDisturb", "Presenting")));
            assert!(busy(Graph, applied, ("Busy", "InAMeeting")));
            assert!(!busy(TeamsApp, applied, ("Available", "Available")));
            assert!(!busy(TeamsApp, applied, ("Away", "Away")));
        }
    }

    #[test]
    fn own_busy_status_does_not_block_the_next_change() {
        use PresenceBackend::{Graph, TeamsApp};
        for applied in [
            "fixed:a:2026-12-22|Busy|InACall|",
            "manual|Busy|InACall|",
            "partial|Busy|InACall|",
        ] {
            assert!(!busy(TeamsApp, Some(applied), ("Busy", "Busy")));
            assert!(!busy(Graph, Some(applied), ("Busy", "InACall")));
            // A real call during this app's own Busy window still counts.
            assert!(busy(TeamsApp, Some(applied), ("Busy", "InACall")));
            assert!(busy(Graph, Some(applied), ("Busy", "InAMeeting")));
        }
    }

    #[test]
    fn expiration_is_clamped_to_graph_range() {
        let now = Utc::now();
        assert_eq!(expiration_duration(now + Duration::minutes(1), now), "PT5M");
        assert_eq!(
            expiration_duration(now + Duration::minutes(90), now),
            "PT1H30M"
        );
        assert_eq!(expiration_duration(now + Duration::hours(8), now), "PT4H");
    }

    #[test]
    fn fixed_window_uses_configured_days() {
        let settings = AppSettings::default().normalized();
        let mut rule = settings.fixed_rules[0].clone();
        rule.enabled = true;
        rule.days = vec!["sun".into()];
        let sunday = NaiveDate::from_ymd_opt(2026, 12, 6).unwrap();
        let timezone = parse_timezone(&settings.time_zone).unwrap();
        assert!(
            fixed_window_for_date(&rule, sunday, timezone, &settings.time_zone)
                .unwrap()
                .is_some()
        );
        let monday = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        assert!(
            fixed_window_for_date(&rule, monday, timezone, &settings.time_zone)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn fixed_window_honors_specific_date() {
        let settings = AppSettings::default().normalized();
        let mut rule = settings.fixed_rules[0].clone();
        rule.enabled = true;
        rule.days = vec![];
        rule.date = Some("2026-12-08".into());
        let timezone = parse_timezone(&settings.time_zone).unwrap();
        assert!(
            fixed_window_for_date(
                &rule,
                NaiveDate::from_ymd_opt(2026, 12, 8).unwrap(),
                timezone,
                &settings.time_zone
            )
            .unwrap()
            .is_some()
        );
        assert!(
            fixed_window_for_date(
                &rule,
                NaiveDate::from_ymd_opt(2026, 12, 9).unwrap(),
                timezone,
                &settings.time_zone
            )
            .unwrap()
            .is_none()
        );
    }

    #[test]
    fn prayer_window_applies_offset() {
        let automation = PrayerAutomation {
            prayer: "dhuhr".into(),
            offset_minutes: 10,
            ..PrayerAutomation::default()
        };
        let timezone = parse_timezone("Africa/Cairo").unwrap();
        let date = NaiveDate::from_ymd_opt(2026, 12, 6).unwrap();
        let time = timezone
            .from_local_datetime(&date.and_hms_opt(12, 0, 0).unwrap())
            .single()
            .unwrap();
        let window = prayer_window(&automation, time, date);
        assert_eq!(
            window.start,
            time.with_timezone(&Utc) + Duration::minutes(10)
        );
    }

    #[test]
    fn pause_modes_parse() {
        assert_eq!(PauseMode::parse("30m").unwrap(), PauseMode::ThirtyMinutes);
        assert_eq!(PauseMode::parse("1h").unwrap(), PauseMode::OneHour);
        assert_eq!(
            PauseMode::parse("next_window").unwrap(),
            PauseMode::NextWindow
        );
        assert_eq!(PauseMode::parse("tomorrow").unwrap(), PauseMode::Tomorrow);
        assert!(PauseMode::parse("forever").is_err());
    }

    #[test]
    fn pause_deadline_fixed_durations() {
        let settings = AppSettings::default().normalized();
        let now = Utc::now();
        assert_eq!(
            pause_deadline(&settings, PauseMode::ThirtyMinutes, now).unwrap(),
            now + Duration::minutes(30)
        );
        assert_eq!(
            pause_deadline(&settings, PauseMode::OneHour, now).unwrap(),
            now + Duration::hours(1)
        );
    }

    #[test]
    fn pause_until_tomorrow_lands_on_local_midnight() {
        let settings = AppSettings::default().normalized();
        let now = Utc::now();
        let until = pause_deadline(&settings, PauseMode::Tomorrow, now).unwrap();
        let timezone = parse_timezone(&settings.time_zone).unwrap();
        let local = until.with_timezone(&timezone);
        assert_eq!(local.hour(), 0);
        assert_eq!(local.minute(), 0);
        assert!(until > now);
    }

    #[test]
    fn pause_until_next_window_matches_upcoming_window() {
        let mut settings = AppSettings::default().normalized();
        settings.prayer = PrayerSettings {
            enabled: true,
            ..PrayerSettings::default()
        };
        let now = Utc::now();
        let expected = upcoming_windows(&settings, now, 7)
            .unwrap()
            .first()
            .map(|window| window.start);
        let until = pause_deadline(&settings, PauseMode::NextWindow, now).unwrap();
        if let Some(expected) = expected {
            assert_eq!(until, expected);
        }
    }

    #[test]
    fn window_sources_parse_from_keys() {
        assert_eq!(
            parse_window_source("fixed:abc-123:2026-12-06"),
            (Some("abc-123".to_string()), None)
        );
        assert_eq!(
            parse_window_source("prayer:dhuhr:2026-12-06"),
            (None, Some("dhuhr".to_string()))
        );
        assert_eq!(parse_window_source("outside-schedule"), (None, None));
    }

    #[test]
    fn upcoming_windows_can_be_generated() {
        let mut settings = AppSettings::default().normalized();
        settings.prayer = PrayerSettings {
            enabled: true,
            ..PrayerSettings::default()
        };
        let windows = upcoming_windows(&settings, Utc::now(), 2).unwrap();
        assert!(!windows.is_empty());
    }
}
