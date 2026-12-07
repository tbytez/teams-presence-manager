use std::sync::Mutex;

use crate::auth::PendingDeviceLogin;
use crate::error::Result;
use crate::scheduler::{RuntimeState, load_runtime};
use crate::settings::AppSettings;
use crate::storage::load_settings;
use crate::tray::TrayHandles;

pub struct AppState {
    pub settings: Mutex<AppSettings>,
    pub runtime: Mutex<RuntimeState>,
    pub pending_device_login: Mutex<Option<PendingDeviceLogin>>,
    pub auth_lock: tokio::sync::Mutex<()>,
    pub http: reqwest::Client,
    /// Filled in during setup once the tray icon exists.
    pub tray: Mutex<Option<TrayHandles>>,
}

impl AppState {
    pub fn new() -> Result<Self> {
        let settings = load_settings().unwrap_or_else(|error| {
            tracing::warn!("Could not load settings; using defaults: {error}");
            AppSettings::default().normalized()
        });
        let runtime = load_runtime().unwrap_or_else(|error| {
            tracing::warn!("Could not load scheduler runtime; starting fresh: {error}");
            RuntimeState::default()
        });
        let http = reqwest::Client::builder()
            .user_agent("teams-presence-manager/0.1.0")
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(crate::error::AppError::from)?;
        Ok(Self {
            settings: Mutex::new(settings),
            runtime: Mutex::new(runtime),
            pending_device_login: Mutex::new(None),
            auth_lock: tokio::sync::Mutex::new(()),
            http,
            tray: Mutex::new(None),
        })
    }
}
