//! A small window that counts down to an update restart and can stop it. The
//! app usually sits hidden in the tray, so the main window cannot do this.

use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, PhysicalPosition, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::sync::oneshot;

const SECONDS: u32 = 60;
const WINDOW: &str = "update-countdown";
const SIZE: (f64, f64) = (380.0, 150.0);
const MARGIN: f64 = 16.0;

static ANSWER: Mutex<Option<oneshot::Sender<bool>>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Countdown {
    version: String,
    seconds_left: u32,
}

/// Returns true to go ahead (time ran out, or the user chose to restart now)
/// and false when the user stopped it.
pub async fn confirm_restart(app: &AppHandle, version: &str) -> tauri::Result<bool> {
    let (sender, mut answer) = oneshot::channel();
    *ANSWER.lock().unwrap() = Some(sender);
    let window = open_window(app).inspect_err(|_| {
        ANSWER.lock().unwrap().take();
    })?;
    let mut proceed = true;
    for seconds_left in (1..=SECONDS).rev() {
        let tick = Countdown {
            version: version.to_string(),
            seconds_left,
        };
        // Repeated every second, so it also reaches a page still loading.
        if let Err(error) = app.emit("update-countdown", tick) {
            tracing::debug!("Could not emit the update countdown: {error}");
        }
        if let Ok(answered) = tokio::time::timeout(Duration::from_secs(1), &mut answer).await {
            proceed = answered.unwrap_or(false);
            break;
        }
    }
    ANSWER.lock().unwrap().take();
    let _ = window.destroy();
    Ok(proceed)
}

/// Answer the running countdown, if there is one.
pub fn respond(restart: bool) {
    if let Some(sender) = ANSWER.lock().unwrap().take() {
        let _ = sender.send(restart);
    }
}

fn open_window(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let window = WebviewWindowBuilder::new(
        app,
        WINDOW,
        WebviewUrl::App(format!("index.html#{WINDOW}").into()),
    )
    .title("Teams Presence Manager update")
    .inner_size(SIZE.0, SIZE.1)
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    // Appearing must not take the keyboard away from whatever is in use.
    .focused(false)
    .visible(false)
    .build()?;
    // Closing it by any other means counts as stopping.
    window.on_window_event(|event| {
        if matches!(event, WindowEvent::CloseRequested { .. }) {
            respond(false);
        }
    });
    if let Some(monitor) = app.primary_monitor()? {
        let (area, scale) = (monitor.work_area(), monitor.scale_factor());
        let edge = |start: i32, length: u32, size: f64| {
            start + length as i32 - ((size + MARGIN) * scale) as i32
        };
        window.set_position(PhysicalPosition::new(
            edge(area.position.x, area.size.width, SIZE.0),
            edge(area.position.y, area.size.height, SIZE.1),
        ))?;
    }
    window.show()?;
    Ok(window)
}
