use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::auth::TokenInfo;
use crate::error::{AppError, Result};

const GRAPH_V1: &str = "https://graph.microsoft.com/v1.0";
const MAX_RETRIES: usize = 2;

#[derive(Debug, Clone)]
pub struct GraphClient {
    http: reqwest::Client,
    token: TokenInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceInfo {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub availability: Option<String>,
    #[serde(default)]
    pub activity: Option<String>,
    #[serde(default)]
    pub status_message: Option<PresenceStatusMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceStatusMessage {
    #[serde(default)]
    pub message: Option<StatusMessageContent>,
    #[serde(default)]
    pub expiry_date_time: Option<DateTimeTimeZone>,
    #[serde(default)]
    pub published_date_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusMessageContent {
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DateTimeTimeZone {
    #[serde(default)]
    pub date_time: Option<String>,
    #[serde(default)]
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphUser {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub user_principal_name: Option<String>,
    #[serde(default)]
    pub mail: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphErrorEnvelope {
    error: Option<GraphErrorBody>,
}

#[derive(Debug, Deserialize)]
struct GraphErrorBody {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

impl GraphClient {
    pub fn new(http: reqwest::Client, token: TokenInfo) -> Self {
        Self { http, token }
    }

    pub fn token_client_id(&self) -> Option<&str> {
        self.token.client_id.as_deref()
    }

    pub async fn me(&self) -> Result<GraphUser> {
        self.get_json::<GraphUser>(&format!(
            "{GRAPH_V1}/me?$select=id,displayName,userPrincipalName,mail"
        ))
        .await
    }

    pub async fn presence(&self) -> Result<PresenceInfo> {
        self.get_json::<PresenceInfo>(&format!("{GRAPH_V1}/me/presence"))
            .await
    }

    pub async fn set_presence(
        &self,
        session_id: &str,
        availability: &str,
        activity: &str,
        expiration_duration: &str,
    ) -> Result<()> {
        let body = json!({
            "sessionId": session_id,
            "availability": availability,
            "activity": activity,
            "expirationDuration": expiration_duration,
        });
        self.post_no_content(&format!("{GRAPH_V1}/me/presence/setPresence"), body)
            .await
    }

    pub async fn clear_presence(&self, session_id: &str) -> Result<()> {
        let body = json!({ "sessionId": session_id });
        match self
            .post_no_content(&format!("{GRAPH_V1}/me/presence/clearPresence"), body)
            .await
        {
            Ok(()) => Ok(()),
            Err(AppError::Graph { status: 404, .. }) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub async fn set_status_message(
        &self,
        message: &str,
        expires_at: Option<DateTime<Utc>>,
    ) -> Result<()> {
        let expiry_date_time = expires_at.map(|expires_at| {
            json!({
                "dateTime": expires_at.format("%Y-%m-%dT%H:%M:%S%.7f").to_string(),
                "timeZone": "UTC",
            })
        });
        let mut status_message = json!({
            "message": {
                "content": message,
                "contentType": "text",
            }
        });
        if let Some(expiry_date_time) = expiry_date_time {
            status_message["expiryDateTime"] = expiry_date_time;
        }
        let body = json!({ "statusMessage": status_message });
        self.post_no_content(&format!("{GRAPH_V1}/me/presence/setStatusMessage"), body)
            .await
    }

    pub async fn clear_status_message(&self) -> Result<()> {
        self.set_status_message("", None).await
    }

    async fn get_json<T>(&self, url: &str) -> Result<T>
    where
        T: for<'de> Deserialize<'de>,
    {
        let mut attempt = 0usize;
        loop {
            let result = self
                .http
                .get(url)
                .header("Authorization", self.token.bearer_header())
                .send()
                .await;
            match result {
                Ok(response) => {
                    let status = response.status();
                    if should_retry_status(status.as_u16()) && attempt < MAX_RETRIES {
                        sleep_before_retry(response.headers().get("retry-after"), attempt).await;
                        attempt += 1;
                        continue;
                    }
                    if !status.is_success() {
                        let body = response.text().await.unwrap_or_default();
                        return Err(graph_error(status.as_u16(), &body));
                    }
                    return response.json::<T>().await.map_err(|error| {
                        AppError::Internal(format!(
                            "Could not parse Microsoft Graph response: {error}"
                        ))
                    });
                }
                Err(error) => {
                    if (error.is_connect() || error.is_timeout()) && attempt < MAX_RETRIES {
                        sleep_before_retry(None, attempt).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(AppError::from(error));
                }
            }
        }
    }

    async fn post_no_content(&self, url: &str, body: serde_json::Value) -> Result<()> {
        let mut attempt = 0usize;
        loop {
            let result = self
                .http
                .post(url)
                .header("Authorization", self.token.bearer_header())
                .json(&body)
                .send()
                .await;
            match result {
                Ok(response) => {
                    let status = response.status();
                    if should_retry_status(status.as_u16()) && attempt < MAX_RETRIES {
                        sleep_before_retry(response.headers().get("retry-after"), attempt).await;
                        attempt += 1;
                        continue;
                    }
                    if !status.is_success() {
                        let body = response.text().await.unwrap_or_default();
                        return Err(graph_error(status.as_u16(), &body));
                    }
                    return Ok(());
                }
                Err(error) => {
                    if error.is_connect() && attempt < MAX_RETRIES {
                        sleep_before_retry(None, attempt).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(AppError::from(error));
                }
            }
        }
    }
}

fn should_retry_status(status: u16) -> bool {
    status == 429 || (500..600).contains(&status)
}

async fn sleep_before_retry(retry_after: Option<&reqwest::header::HeaderValue>, attempt: usize) {
    let retry_after_seconds = retry_after
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .map(|seconds| seconds.min(30));
    let seconds = retry_after_seconds.unwrap_or_else(|| 1_u64 << attempt.min(3));
    tokio::time::sleep(std::time::Duration::from_secs(seconds)).await;
}

fn graph_error(status: u16, body: &str) -> AppError {
    let message = serde_json::from_str::<GraphErrorEnvelope>(body)
        .ok()
        .and_then(|envelope| envelope.error)
        .map(|error| match (error.code, error.message) {
            (Some(code), Some(message)) => format!("{code}: {message}"),
            (None, Some(message)) => message,
            (Some(code), None) => code,
            (None, None) => body.trim().chars().take(500).collect(),
        })
        .unwrap_or_else(|| body.trim().chars().take(500).collect());

    match status {
        401 => AppError::Auth(format!(
            "Microsoft Graph rejected the access token: {message}"
        )),
        403 => AppError::PermissionDenied(format!(
            "{message}. Confirm that the signed-in user consented to Presence.ReadWrite."
        )),
        _ => AppError::Graph { status, message },
    }
}
