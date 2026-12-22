mod auth;
mod countdown;
mod error;
mod graph;
mod portable;
mod prayer;
mod scheduler;
mod settings;
mod state;
mod storage;
mod teams_app;
mod teams_log;
mod tray;
mod updater;

use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

use auth::{
    AuthState, DeviceLoginInfo, PendingDeviceLogin, PollOutcome, auth_state, begin_device_flow,
    delete_token, poll_device_flow, store_token,
};
use error::Result as AppResult;
use graph::{GraphUser, PresenceInfo};
use prayer::{PrayerTimeInfo, prayer_time_infos};
use scheduler::{
    PauseMode, SchedulerSnapshot, WindowInfo, graph_client_for_app, presence_session_id,
    scheduler_loop, snapshot,
};
use settings::{AppSettings, PresenceBackend};
use state::AppState;

type CommandResult<T> = std::result::Result<T, String>;

fn command_error<T>(result: AppResult<T>) -> CommandResult<T> {
    result.map_err(|error| error.user_message())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Dashboard {
    auth: AuthState,
    scheduler: SchedulerSnapshot,
    presence: Option<PresenceInfo>,
    profile: Option<GraphUser>,
    presence_error: Option<String>,
    prayer_times_today: Vec<PrayerTimeInfo>,
    prayer_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManualPresenceRequest {
    availability: String,
    activity: String,
    duration_minutes: u32,
    #[serde(default)]
    status_message: Option<String>,
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
async fn save_settings(settings: AppSettings, app: AppHandle) -> CommandResult<AppSettings> {
    let normalized = settings.normalized();
    command_error(normalized.validate())?;
    command_error(storage::save_settings(&normalized))?;
    let previous = {
        let state = app.state::<AppState>();
        std::mem::replace(&mut *state.settings.lock().unwrap(), normalized.clone())
    };
    if previous.presence_backend != normalized.presence_backend {
        release_previous_backend(&app, &previous).await;
    }
    if let Err(error) = app.emit("settings-updated", &normalized) {
        tracing::debug!("Could not emit settings update: {error}");
    }
    emit_scheduler_snapshot(&app);
    tray::refresh_tray(&app);
    Ok(normalized)
}

/// Best-effort: a status left behind by the old backend could outrank the new
/// one, but being unable to clear it must not block switching.
async fn release_previous_backend(app: &AppHandle, previous: &AppSettings) {
    let state = app.state::<AppState>();
    let mut published = state.runtime.lock().unwrap().clone();
    if let Err(error) = scheduler::cleanup_applied_presence(app, previous, &mut published).await {
        tracing::warn!("Could not clear presence from the previous backend: {error}");
    }
    let mut runtime = state.runtime.lock().unwrap();
    runtime.last_applied_key = None;
    runtime.last_applied_message = None;
    runtime.last_write_at = None;
    runtime.manual_override_until = None;
    runtime.override_label = None;
    runtime.consecutive_failures = 0;
    runtime.last_notified_error = None;
    runtime.last_error = None;
    runtime.last_error_at = None;
    runtime.last_event = Some("Presence method changed".to_string());
    if let Err(error) = scheduler::save_runtime(&runtime) {
        tracing::warn!("Could not save runtime after changing presence method: {error}");
    }
}

#[tauri::command]
fn get_auth_state(app: AppHandle) -> AuthState {
    current_auth_state(&app)
}

#[tauri::command]
async fn begin_device_login(app: AppHandle) -> CommandResult<DeviceLoginInfo> {
    let (http, settings) = {
        let state = app.state::<AppState>();
        (state.http.clone(), state.settings.lock().unwrap().clone())
    };
    let (pending, info) = command_error(
        begin_device_flow(&http, &settings.effective_client_id(), &settings.tenant_id).await,
    )?;
    {
        let state = app.state::<AppState>();
        *state.pending_device_login.lock().unwrap() = Some(pending.clone());
    }
    spawn_device_login_poller(app.clone(), pending);
    emit_auth_state(&app);
    Ok(info)
}

#[tauri::command]
fn cancel_device_login(app: AppHandle) {
    let state = app.state::<AppState>();
    *state.pending_device_login.lock().unwrap() = None;
    emit_auth_state(&app);
}

#[tauri::command]
async fn sign_out(app: AppHandle) -> CommandResult<()> {
    let (settings, had_status_message) = {
        let state = app.state::<AppState>();
        (
            state.settings.lock().unwrap().clone(),
            state.runtime.lock().unwrap().last_applied_message.is_some(),
        )
    };

    // Best-effort cleanup: signing out should not leave a long-lived application
    // presence session behind, but a network or Graph failure must not trap the user.
    if let Ok(client) = graph_client_for_app(&app, &settings).await {
        let session_id = presence_session_id(&settings, &client);
        let _ = client.clear_presence(&session_id).await;
        if had_status_message {
            let _ = client.clear_status_message().await;
        }
    }

    {
        let state = app.state::<AppState>();
        *state.pending_device_login.lock().unwrap() = None;
    }
    command_error(delete_token())?;

    let runtime = {
        let state = app.state::<AppState>();
        let mut runtime = state.runtime.lock().unwrap().clone();
        runtime.last_applied_key = None;
        runtime.last_applied_message = None;
        runtime.last_write_at = None;
        runtime.manual_override_until = None;
        runtime.override_label = None;
        runtime.active_label = None;
        runtime.active_until = None;
        runtime.active_availability = None;
        runtime.active_activity = None;
        runtime.last_event = Some("Signed out; app presence cleanup attempted".to_string());
        *state.runtime.lock().unwrap() = runtime.clone();
        runtime
    };
    if let Err(error) = scheduler::save_runtime(&runtime) {
        tracing::warn!("Could not save runtime after sign-out: {error}");
    }
    emit_auth_state(&app);
    emit_scheduler_snapshot(&app);
    Ok(())
}

#[tauri::command]
fn get_launch_at_login(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_launch_at_login(enabled: bool, app: AppHandle) -> CommandResult<bool> {
    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    result.map_err(|error| format!("Could not update launch-at-login: {error}"))?;
    manager
        .is_enabled()
        .map_err(|error| format!("Could not verify launch-at-login: {error}"))
}

#[tauri::command]
async fn refresh_presence(app: AppHandle) -> CommandResult<PresenceInfo> {
    let settings = {
        let state = app.state::<AppState>();
        state.settings.lock().unwrap().clone()
    };
    if settings.presence_backend == PresenceBackend::TeamsApp {
        return command_error(teams_app::read_presence().await.map(|(info, _)| info));
    }
    let client = command_error(graph_client_for_app(&app, &settings).await)?;
    command_error(client.presence().await)
}

#[tauri::command]
async fn apply_presence_now(
    request: ManualPresenceRequest,
    app: AppHandle,
) -> CommandResult<serde_json::Value> {
    let end = command_error(
        scheduler::apply_manual_presence(
            &app,
            &request.availability,
            &request.activity,
            request.duration_minutes,
            request.status_message,
            "Manual presence test",
        )
        .await,
    )?;
    Ok(serde_json::json!({
        "applied": true,
        "until": end,
    }))
}

#[tauri::command]
fn pause_automation(mode: String, app: AppHandle) -> CommandResult<serde_json::Value> {
    let mode = command_error(PauseMode::parse(&mode))?;
    let until = command_error(scheduler::pause(&app, mode))?;
    Ok(serde_json::json!({
        "paused": true,
        "pausedUntil": until,
    }))
}

#[tauri::command]
fn resume_automation(app: AppHandle) -> CommandResult<serde_json::Value> {
    command_error(scheduler::resume(&app))?;
    Ok(serde_json::json!({ "paused": false }))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DayPreview {
    /// Local date in the configured schedule time zone, YYYY-MM-DD.
    date: String,
    windows: Vec<WindowInfo>,
}

#[tauri::command]
fn get_schedule_preview(days: Option<u32>, app: AppHandle) -> CommandResult<Vec<DayPreview>> {
    let settings = {
        let state = app.state::<AppState>();
        state.settings.lock().unwrap().clone()
    };
    let timezone = command_error(settings::parse_timezone(&settings.time_zone))?;
    let today = Utc::now().with_timezone(&timezone).date_naive();
    let count = i64::from(days.unwrap_or(7).clamp(1, 14));
    let mut output = Vec::new();
    for offset in 0..count.max(1) {
        let date = today + chrono::Duration::days(offset);
        let mut windows: Vec<WindowInfo> =
            command_error(scheduler::windows_for_date(&settings, date))?
                .iter()
                .map(WindowInfo::from)
                .collect();
        windows.sort_by_key(|window| window.start_minutes);
        output.push(DayPreview {
            date: date.format("%Y-%m-%d").to_string(),
            windows,
        });
    }
    Ok(output)
}

#[tauri::command]
async fn clear_presence_now(app: AppHandle) -> CommandResult<serde_json::Value> {
    let settings = {
        let state = app.state::<AppState>();
        state.settings.lock().unwrap().clone()
    };
    let should_clear_status = {
        let state = app.state::<AppState>();
        state.runtime.lock().unwrap().last_applied_message.is_some()
    };
    command_error(scheduler::clear_published_presence(&app, &settings, should_clear_status).await)?;
    let runtime = {
        let state = app.state::<AppState>();
        let mut runtime = state.runtime.lock().unwrap().clone();
        runtime.manual_override_until = None;
        runtime.override_label = None;
        runtime.last_applied_key = None;
        runtime.last_applied_message = None;
        runtime.last_write_at = None;
        runtime.active_label = None;
        runtime.active_until = None;
        runtime.active_availability = None;
        runtime.active_activity = None;
        runtime.last_event = Some("Presence cleared manually".to_string());
        *state.runtime.lock().unwrap() = runtime.clone();
        runtime
    };
    if let Err(error) = scheduler::save_runtime(&runtime) {
        tracing::warn!("Could not save runtime after clearing presence: {error}");
    }
    emit_scheduler_snapshot(&app);
    Ok(serde_json::json!({ "cleared": true }))
}

#[tauri::command]
fn preview_prayer_times(
    date: Option<String>,
    app: AppHandle,
) -> CommandResult<Vec<PrayerTimeInfo>> {
    let settings = {
        let state = app.state::<AppState>();
        state.settings.lock().unwrap().clone()
    };
    let timezone = command_error(settings::parse_timezone(&settings.prayer.time_zone))?;
    let date = match date
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) => NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .map_err(|_| "Date must use YYYY-MM-DD format".to_string())?,
        None => Utc::now().with_timezone(&timezone).date_naive(),
    };
    command_error(prayer_time_infos(date, &settings.prayer))
}

#[tauri::command]
async fn get_dashboard(app: AppHandle) -> Dashboard {
    let (settings, runtime) = {
        let state = app.state::<AppState>();
        (
            state.settings.lock().unwrap().clone(),
            state.runtime.lock().unwrap().clone(),
        )
    };
    let auth = current_auth_state(&app);
    let scheduler_snapshot = snapshot(&settings, &runtime);

    let mut presence = None;
    let mut profile = None;
    let mut presence_error = None;
    if settings.presence_backend == PresenceBackend::TeamsApp {
        // The dashboard polls; leave Teams alone while nobody is looking.
        let visible = app
            .get_webview_window("main")
            .is_some_and(|window| window.is_visible().unwrap_or(false));
        if visible {
            match teams_app::read_presence().await.map(|(info, _)| info) {
                Ok(value) => presence = Some(value),
                Err(error) => presence_error = Some(error.user_message()),
            }
        }
    } else if auth.signed_in {
        match graph_client_for_app(&app, &settings).await {
            Ok(client) => {
                match client.presence().await {
                    Ok(value) => presence = Some(value),
                    Err(error) => presence_error = Some(error.user_message()),
                }
                profile = client.me().await.ok();
            }
            Err(error) => presence_error = Some(error.user_message()),
        }
    }

    let timezone = settings::parse_timezone(&settings.prayer.time_zone)
        .unwrap_or_else(|_| "Africa/Cairo".parse().unwrap());
    let today = Utc::now().with_timezone(&timezone).date_naive();
    let (prayer_times_today, prayer_error) = match prayer_time_infos(today, &settings.prayer) {
        Ok(times) => (times, None),
        Err(error) => (Vec::new(), Some(error.user_message())),
    };

    Dashboard {
        auth,
        scheduler: scheduler_snapshot,
        presence,
        profile,
        presence_error,
        prayer_times_today,
        prayer_error,
    }
}

fn spawn_device_login_poller(app: AppHandle, pending: PendingDeviceLogin) {
    tauri::async_runtime::spawn(async move {
        let pending_id = pending.id.clone();
        let http = app.state::<AppState>().http.clone();
        let checker_app = app.clone();
        let result = poll_device_flow(&http, pending, move |id| {
            let state = checker_app.state::<AppState>();
            state
                .pending_device_login
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|pending| pending.id == id)
        })
        .await;

        let (success, error_message) = match result {
            Ok((PollOutcome::SignedIn, Some(token))) => match store_token(&token) {
                Ok(()) => (true, None),
                Err(error) => (false, Some(error.user_message())),
            },
            Ok((PollOutcome::Cancelled, _)) => (false, Some("Sign-in cancelled".to_string())),
            Ok((PollOutcome::Expired, _)) => (
                false,
                Some("The Microsoft device code expired before sign-in completed".to_string()),
            ),
            Ok((PollOutcome::SignedIn, None)) => (
                false,
                Some("Microsoft sign-in completed without a token".to_string()),
            ),
            Err(error) => (false, Some(error.user_message())),
        };

        {
            let state = app.state::<AppState>();
            let mut pending_guard = state.pending_device_login.lock().unwrap();
            if pending_guard
                .as_ref()
                .is_none_or(|current| current.id != pending_id)
            {
                return;
            }
            *pending_guard = None;
        }
        emit_auth_state(&app);
        if let Err(error) = app.emit(
            "device-login-finished",
            serde_json::json!({
                "success": success,
                "error": error_message,
            }),
        ) {
            tracing::debug!("Could not emit device login completion: {error}");
        }
    });
}

fn current_auth_state(app: &AppHandle) -> AuthState {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let pending = state.pending_device_login.lock().unwrap().is_some();
    auth_state(&settings, pending)
}

fn emit_auth_state(app: &AppHandle) {
    let auth = current_auth_state(app);
    if let Err(error) = app.emit("auth-changed", auth) {
        tracing::debug!("Could not emit auth state: {error}");
    }
}

fn emit_scheduler_snapshot(app: &AppHandle) {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let runtime = state.runtime.lock().unwrap().clone();
    if let Err(error) = app.emit("scheduler-updated", snapshot(&settings, &runtime)) {
        tracing::debug!("Could not emit scheduler update: {error}");
    }
}

#[tauri::command]
async fn check_updates(app: AppHandle) -> updater::UpdateCheckResult {
    updater::check_and_update(&app, true).await
}

#[tauri::command]
fn answer_update_restart(restart: bool) {
    countdown::respond(restart);
}

#[tauri::command]
async fn get_rollback_options(app: AppHandle) -> CommandResult<updater::RollbackOptions> {
    command_error(updater::rollback_options(&app).await)
}

#[tauri::command]
async fn roll_back(version: String, app: AppHandle) -> CommandResult<updater::UpdateCheckResult> {
    command_error(updater::roll_back(&app, &version).await)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let app_state = AppState::new().unwrap_or_else(|error| {
        eprintln!("Could not initialize application state: {error}");
        std::process::exit(1);
    });

    tauri::Builder::default()
        // Must stay first, so a second copy exits before it starts anything.
        // Installed and portable copies count as the same app.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // Launch at login stays in the tray even if the app already runs.
            if !args.iter().any(|arg| arg == "--hidden") {
                tray::show_main_window(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            // Launch-at-login starts hidden in the tray; the dashboard opens
            // from the tray menu or by launching the app again.
            Some(vec!["--hidden"]),
        ))
        .manage(app_state)
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(scheduler_loop(handle.clone()));
            tauri::async_runtime::spawn(updater::update_loop(handle));
            if let Some(window) = app.get_webview_window("main") {
                tray::close_to_tray(&window);
                if std::env::args().any(|arg| arg == "--hidden") {
                    let _ = window.hide();
                }
            }
            match tray::build_tray(app) {
                Ok(handles) => {
                    *app.state::<AppState>().tray.lock().unwrap() = Some(handles);
                    tray::refresh_tray(app.handle());
                }
                Err(error) => tracing::warn!("Could not create system tray icon: {error}"),
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            get_auth_state,
            begin_device_login,
            cancel_device_login,
            sign_out,
            refresh_presence,
            apply_presence_now,
            clear_presence_now,
            pause_automation,
            resume_automation,
            get_schedule_preview,
            get_launch_at_login,
            set_launch_at_login,
            preview_prayer_times,
            get_dashboard,
            check_updates,
            answer_update_restart,
            get_rollback_options,
            roll_back,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
