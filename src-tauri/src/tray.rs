use std::sync::atomic::{AtomicBool, Ordering};

use chrono::Utc;
use tauri::{
    AppHandle, Manager, WebviewWindow, WindowEvent,
    image::Image,
    menu::{MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
};

use crate::scheduler::{self, PauseMode, snapshot};
use crate::settings::presence_display;
use crate::state::AppState;

/// Set when the user picks Quit from the tray menu, so the close-to-tray
/// interception does not swallow the real exit.
pub static FORCE_QUIT: AtomicBool = AtomicBool::new(false);

/// Handles to the tray icon and the menu items whose text/enabled state track
/// the scheduler. Stored in `AppState` after setup.
pub struct TrayHandles {
    icon: TrayIcon<tauri::Wry>,
    status_item: MenuItem<tauri::Wry>,
    next_item: MenuItem<tauri::Wry>,
    error_item: MenuItem<tauri::Wry>,
    paused_item: MenuItem<tauri::Wry>,
    pause_menu: Submenu<tauri::Wry>,
    resume_item: MenuItem<tauri::Wry>,
}

pub fn build_tray(app: &tauri::App) -> std::result::Result<TrayHandles, tauri::Error> {
    let status_item = MenuItemBuilder::with_id("status", "Status: unknown")
        .enabled(false)
        .build(app)?;
    let next_item = MenuItemBuilder::with_id("next", "No upcoming windows")
        .enabled(false)
        .build(app)?;
    let error_item = MenuItemBuilder::with_id("error", "No recent write errors")
        .enabled(false)
        .build(app)?;
    let paused_item = MenuItemBuilder::with_id("paused", "Automation running")
        .enabled(false)
        .build(app)?;
    let open_item = MenuItemBuilder::with_id("open", "Open dashboard").build(app)?;

    let pause_30m = MenuItemBuilder::with_id("pause_30m", "For 30 minutes").build(app)?;
    let pause_1h = MenuItemBuilder::with_id("pause_1h", "For 1 hour").build(app)?;
    let pause_next =
        MenuItemBuilder::with_id("pause_next", "Until next scheduled window").build(app)?;
    let pause_tomorrow = MenuItemBuilder::with_id("pause_tomorrow", "Until tomorrow").build(app)?;
    let pause_menu = SubmenuBuilder::new(app, "Pause automation")
        .items(&[&pause_30m, &pause_1h, &pause_next, &pause_tomorrow])
        .build()?;
    let resume_item = MenuItemBuilder::with_id("resume", "Resume automation")
        .enabled(false)
        .build(app)?;

    let set_available = MenuItemBuilder::with_id("set_available", "Set Available").build(app)?;
    let set_busy = MenuItemBuilder::with_id("set_busy", "Set Busy").build(app)?;
    let set_dnd = MenuItemBuilder::with_id("set_dnd", "Set Do not disturb").build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Quit Teams Presence Manager").build(app)?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &status_item,
            &next_item,
            &error_item,
            &paused_item,
            &PredefinedMenuItem::separator(app)?,
            &open_item,
            &PredefinedMenuItem::separator(app)?,
            &pause_menu,
            &resume_item,
            &PredefinedMenuItem::separator(app)?,
            &set_available,
            &set_busy,
            &set_dnd,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ])
        .build()?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("Teams Presence Manager")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| handle_menu_event(app, event.id().0.as_str()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let icon = builder.build(app)?;

    Ok(TrayHandles {
        icon,
        status_item,
        next_item,
        error_item,
        paused_item,
        pause_menu,
        resume_item,
    })
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "open" => show_main_window(app),
        "pause_30m" | "pause_1h" | "pause_next" | "pause_tomorrow" => {
            let mode = match id {
                "pause_30m" => PauseMode::ThirtyMinutes,
                "pause_1h" => PauseMode::OneHour,
                "pause_next" => PauseMode::NextWindow,
                _ => PauseMode::Tomorrow,
            };
            if let Err(error) = scheduler::pause(app, mode) {
                tracing::warn!("Could not pause automation from tray: {error}");
            }
        }
        "resume" => {
            if let Err(error) = scheduler::resume(app) {
                tracing::warn!("Could not resume automation from tray: {error}");
            }
        }
        "set_available" | "set_busy" | "set_dnd" => {
            let (availability, activity, label) = match id {
                "set_available" => ("Available", "Available", "Tray: Available"),
                "set_busy" => ("Busy", "InACall", "Tray: Busy"),
                _ => ("DoNotDisturb", "Presenting", "Tray: Do not disturb"),
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                // Hold for the Graph maximum of four hours; the scheduler is
                // paused for that window through the manual override.
                if let Err(error) =
                    scheduler::apply_manual_presence(&app, availability, activity, 240, None, label)
                        .await
                {
                    tracing::warn!("Tray presence action failed: {error}");
                }
            });
        }
        "quit" => {
            FORCE_QUIT.store(true, Ordering::Relaxed);
            app.exit(0);
        }
        _ => {}
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Closing the window hides it to the tray instead of exiting; Quit in the
/// tray menu is the only way out, which is what a background utility needs.
pub fn close_to_tray(window: &WebviewWindow<tauri::Wry>) {
    let tracked = window.clone();
    let hidden = window.clone();
    tracked.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event
            && !FORCE_QUIT.load(Ordering::Relaxed)
        {
            api.prevent_close();
            let _ = hidden.hide();
        }
    });
}

/// Sync tray menu texts, tooltip, and icon color with the latest scheduler
/// state. Called after every committed runtime change.
pub fn refresh_tray(app: &AppHandle) {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let runtime = state.runtime.lock().unwrap().clone();
    let guard = state.tray.lock().unwrap();
    let Some(handles) = guard.as_ref() else {
        return;
    };

    let now = Utc::now();
    let paused = runtime.paused_until.is_some_and(|until| until > now);
    let failing = settings.scheduler_enabled && runtime.last_error.is_some();

    let status_text = if !settings.scheduler_enabled {
        "Scheduler disabled".to_string()
    } else if let (Some(availability), Some(activity)) = (
        runtime.active_availability.as_deref(),
        runtime.active_activity.as_deref(),
    ) {
        let label = presence_display(availability, activity);
        match runtime.active_label.as_deref() {
            Some(active) => format!("{label} · {active}"),
            None => label,
        }
    } else {
        "No active window".to_string()
    };
    let _ = handles
        .status_item
        .set_text(format!("Status: {status_text}"));

    let snap = snapshot(&settings, &runtime);
    let next_text = match snap.next_windows.first() {
        Some(window) => format!(
            "Next: {} at {}",
            window.label,
            window
                .start
                .with_timezone(&chrono::Local)
                .format("%a %H:%M")
        ),
        None => "No upcoming windows".to_string(),
    };
    let _ = handles.next_item.set_text(&next_text);

    let error_text = match runtime.last_error.as_deref() {
        Some(error) if failing => {
            let short: String = error.chars().take(90).collect();
            format!("⚠ Write failing: {short}")
        }
        _ => "No recent write errors".to_string(),
    };
    let _ = handles.error_item.set_text(&error_text);

    let paused_text = match runtime.paused_until {
        Some(until) if paused => format!(
            "Paused until {}",
            until.with_timezone(&chrono::Local).format("%a %H:%M")
        ),
        _ => "Automation running".to_string(),
    };
    let _ = handles.paused_item.set_text(&paused_text);
    let _ = handles.pause_menu.set_enabled(!paused);
    let _ = handles.resume_item.set_enabled(paused);

    let mut tooltip = format!("Teams Presence Manager\n{status_text}\n{next_text}");
    if paused {
        tooltip.push_str("\nAutomation paused");
    }
    if failing {
        tooltip.push_str("\n⚠ Presence writes failing");
    }
    let _ = handles.icon.set_tooltip(Some(tooltip));

    let (rgb, filled) = if failing {
        ((239, 68, 68), true) // red: writes failing
    } else if paused {
        ((245, 158, 11), false) // amber ring: paused
    } else if !settings.scheduler_enabled {
        ((82, 82, 91), true) // dark gray: automation off
    } else {
        match runtime
            .active_availability
            .as_deref()
            .or(runtime.live_availability.as_deref())
        {
            Some("Available") => ((34, 197, 94), true),
            Some("Busy") => ((239, 68, 68), true),
            Some("DoNotDisturb") => ((168, 85, 247), true),
            Some("Away") | Some("BeRightBack") => ((234, 179, 8), true),
            _ => ((113, 113, 122), true), // idle zinc
        }
    };
    let _ = handles
        .icon
        .set_icon(Some(dot_icon(rgb.0, rgb.1, rgb.2, filled)));
}

/// Generate a small status-dot icon at runtime so the tray can reflect state
/// without shipping multiple icon assets. `filled = false` draws a ring.
fn dot_icon(r: u8, g: u8, b: u8, filled: bool) -> Image<'static> {
    const SIZE: usize = 32;
    let mut rgba = vec![0u8; SIZE * SIZE * 4];
    let center = (SIZE as f64 - 1.0) / 2.0;
    let outer = 12.0_f64;
    let inner = outer - 3.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f64 - center;
            let dy = y as f64 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let coverage = (outer - dist).clamp(0.0, 1.0);
            if coverage <= 0.0 {
                continue;
            }
            let alpha = if filled || dist > inner {
                (coverage * 255.0) as u8
            } else {
                0
            };
            if alpha == 0 {
                continue;
            }
            let i = (y * SIZE + x) * 4;
            rgba[i] = r;
            rgba[i + 1] = g;
            rgba[i + 2] = b;
            rgba[i + 3] = alpha;
        }
    }
    Image::new_owned(rgba, SIZE as u32, SIZE as u32)
}
