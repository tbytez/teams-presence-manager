use thiserror::Error;

pub type Result<T> = std::result::Result<T, AppError>;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Invalid input: {0}")]
    InvalidInput(String),
    #[error("Authentication failed: {0}")]
    Auth(String),
    #[error("Microsoft Graph permission denied: {0}")]
    PermissionDenied(String),
    #[error("Network error: {0}")]
    Network(String),
    #[error("Microsoft Graph error ({status}): {message}")]
    Graph { status: u16, message: String },
    #[error("Teams app: {0}")]
    TeamsApp(String),
    #[error("Secure token storage error: {0}")]
    Keyring(String),
    #[error("Update failed: {0}")]
    Update(String),
    #[error("Settings error: {0}")]
    Settings(String),
    #[error("Prayer time calculation error: {0}")]
    Prayer(String),
    #[error("Internal error: {0}")]
    Internal(String),
}

impl AppError {
    pub fn user_message(&self) -> String {
        self.to_string()
    }
}

impl From<reqwest::Error> for AppError {
    fn from(value: reqwest::Error) -> Self {
        if value.is_connect() || value.is_timeout() || value.is_request() {
            Self::Network(value.to_string())
        } else {
            Self::Internal(value.to_string())
        }
    }
}

impl From<serde_json::Error> for AppError {
    fn from(value: serde_json::Error) -> Self {
        Self::Internal(format!("JSON error: {value}"))
    }
}

impl From<std::io::Error> for AppError {
    fn from(value: std::io::Error) -> Self {
        Self::Internal(format!("I/O error: {value}"))
    }
}
