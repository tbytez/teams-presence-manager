use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, Result};
use crate::settings::{AppSettings, GRAPH_SCOPES};

const KEYRING_SERVICE: &str = "teams-prayer-presence";
const KEYRING_ACCOUNT: &str = "microsoft-graph-token";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenInfo {
    pub access_token: String,
    pub token_type: String,
    pub expires_at: Option<DateTime<Utc>>,
    pub scope: Option<String>,
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub tenant_id: Option<String>,
}

impl TokenInfo {
    pub fn expires_within(&self, duration: Duration) -> bool {
        self.expires_at
            .is_some_and(|expires_at| expires_at <= Utc::now() + duration)
    }

    pub fn bearer_header(&self) -> String {
        format!("Bearer {}", self.access_token)
    }

    pub fn unverified_claims(&self) -> Option<TokenClaims> {
        let payload = self.access_token.split('.').nth(1)?;
        let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct MsTokenResponse {
    pub access_token: String,
    #[serde(default = "default_token_type")]
    pub token_type: String,
    #[serde(default)]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub refresh_token: Option<String>,
}

fn default_token_type() -> String {
    "Bearer".to_string()
}

impl MsTokenResponse {
    pub fn into_token_info(self, client_id: &str, tenant_id: &str) -> TokenInfo {
        let expires_at = self
            .expires_in
            .map(|seconds| Utc::now() + Duration::seconds(seconds as i64));
        TokenInfo {
            access_token: self.access_token,
            token_type: self.token_type,
            expires_at,
            scope: self.scope,
            refresh_token: self.refresh_token,
            client_id: Some(client_id.to_string()),
            tenant_id: Some(tenant_id.to_string()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TokenClaims {
    #[serde(default)]
    pub preferred_username: Option<String>,
    #[serde(default)]
    pub upn: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub scp: Option<String>,
}

impl TokenClaims {
    pub fn user_label(&self) -> Option<String> {
        self.name
            .clone()
            .or_else(|| self.preferred_username.clone())
            .or_else(|| self.upn.clone())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthState {
    pub signed_in: bool,
    pub user_label: Option<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub scope: Option<String>,
    pub client_id: String,
    pub tenant_id: String,
    pub uses_builtin_client: bool,
    pub pending_device_login: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLoginInfo {
    pub id: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_at: DateTime<Utc>,
    pub interval_seconds: u64,
    pub message: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PendingDeviceLogin {
    pub id: String,
    pub device_code: String,
    pub client_id: String,
    pub tenant_id: String,
    pub interval_seconds: u64,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct DeviceCodeResponse {
    device_code: String,
    user_code: String,
    #[serde(default, alias = "verification_url")]
    verification_uri: String,
    #[serde(default)]
    expires_in: Option<u64>,
    #[serde(default = "default_interval")]
    interval: u64,
    #[serde(default)]
    message: Option<String>,
}

fn default_interval() -> u64 {
    5
}

#[derive(Debug, Deserialize)]
struct OAuthErrorBody {
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    error_description: Option<String>,
}

pub async fn begin_device_flow(
    http: &reqwest::Client,
    client_id: &str,
    tenant_id: &str,
) -> Result<(PendingDeviceLogin, DeviceLoginInfo)> {
    let url = format!("https://login.microsoftonline.com/{tenant_id}/oauth2/v2.0/devicecode");
    let response = http
        .post(url)
        .form(&[("client_id", client_id), ("scope", GRAPH_SCOPES)])
        .send()
        .await
        .map_err(|error| {
            AppError::Network(format!("Could not start Microsoft sign-in: {error}"))
        })?;

    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Auth(format!(
            "Microsoft rejected the device sign-in request: {}",
            oauth_error_message(&body)
        )));
    }
    let device: DeviceCodeResponse = serde_json::from_str(&body).map_err(|error| {
        AppError::Auth(format!(
            "Could not parse Microsoft's device sign-in response: {error}"
        ))
    })?;

    let id = Uuid::new_v4().to_string();
    let expires_at = Utc::now() + Duration::seconds(device.expires_in.unwrap_or(900) as i64);
    let pending = PendingDeviceLogin {
        id: id.clone(),
        device_code: device.device_code,
        client_id: client_id.to_string(),
        tenant_id: tenant_id.to_string(),
        interval_seconds: device.interval.max(3),
        expires_at,
    };
    let info = DeviceLoginInfo {
        id,
        user_code: device.user_code,
        verification_uri: device.verification_uri,
        expires_at,
        interval_seconds: pending.interval_seconds,
        message: device.message,
    };
    Ok((pending, info))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PollOutcome {
    SignedIn,
    Cancelled,
    Expired,
}

pub async fn poll_device_flow<F>(
    http: &reqwest::Client,
    pending: PendingDeviceLogin,
    mut still_pending: F,
) -> Result<(PollOutcome, Option<TokenInfo>)>
where
    F: FnMut(&str) -> bool,
{
    let token_url = format!(
        "https://login.microsoftonline.com/{}/oauth2/v2.0/token",
        pending.tenant_id
    );
    let mut interval = pending.interval_seconds.max(3);

    loop {
        if !still_pending(&pending.id) {
            return Ok((PollOutcome::Cancelled, None));
        }
        if Utc::now() >= pending.expires_at {
            return Ok((PollOutcome::Expired, None));
        }
        tokio::time::sleep(std::time::Duration::from_secs(interval)).await;
        if !still_pending(&pending.id) {
            return Ok((PollOutcome::Cancelled, None));
        }

        let response = http
            .post(&token_url)
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("client_id", pending.client_id.as_str()),
                ("device_code", pending.device_code.as_str()),
            ])
            .send()
            .await
            .map_err(|error| {
                AppError::Network(format!("Could not finish Microsoft sign-in: {error}"))
            })?;

        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if status.is_success() {
            let token: MsTokenResponse = serde_json::from_str(&body).map_err(|error| {
                AppError::Auth(format!(
                    "Could not parse Microsoft's token response: {error}"
                ))
            })?;
            return Ok((
                PollOutcome::SignedIn,
                Some(token.into_token_info(&pending.client_id, &pending.tenant_id)),
            ));
        }

        let error = serde_json::from_str::<OAuthErrorBody>(&body).unwrap_or(OAuthErrorBody {
            error: None,
            error_description: Some(body.clone()),
        });
        match error.error.as_deref() {
            Some("authorization_pending") => continue,
            Some("slow_down") => {
                interval += 2;
                continue;
            }
            Some("authorization_declined") => {
                return Err(AppError::Auth("Microsoft sign-in was declined".into()));
            }
            Some("expired_token") => return Ok((PollOutcome::Expired, None)),
            Some(other) => {
                let description = error.error_description.unwrap_or_else(|| other.to_string());
                return Err(AppError::Auth(format!(
                    "Microsoft sign-in failed ({other}): {description}"
                )));
            }
            None => {
                return Err(AppError::Auth(format!(
                    "Microsoft sign-in failed with HTTP {}: {}",
                    status.as_u16(),
                    oauth_error_message(&body)
                )));
            }
        }
    }
}

fn oauth_error_message(body: &str) -> String {
    if let Ok(error) = serde_json::from_str::<OAuthErrorBody>(body) {
        match (error.error, error.error_description) {
            (Some(code), Some(description)) => return format!("{code}: {description}"),
            (Some(code), None) => return code,
            (None, Some(description)) => return description,
            _ => {}
        }
    }
    body.trim().chars().take(500).collect()
}

pub fn store_token(token: &TokenInfo) -> Result<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|error| AppError::Keyring(error.to_string()))?;
    let serialized = serde_json::to_string(token)?;
    entry.set_password(&serialized).map_err(|error| {
        AppError::Keyring(format!(
            "Could not save the Microsoft token securely: {error}"
        ))
    })
}

pub fn load_token() -> Result<Option<TokenInfo>> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|error| AppError::Keyring(error.to_string()))?;
    match entry.get_password() {
        Ok(serialized) => serde_json::from_str(&serialized)
            .map(Some)
            .map_err(|error| {
                AppError::Keyring(format!("Stored Microsoft token is unreadable: {error}"))
            }),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(AppError::Keyring(format!(
            "Could not read the Microsoft token from secure storage: {error}"
        ))),
    }
}

pub fn delete_token() -> Result<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|error| AppError::Keyring(error.to_string()))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(AppError::Keyring(format!(
            "Could not remove the Microsoft token from secure storage: {error}"
        ))),
    }
}

pub async fn get_valid_token(http: &reqwest::Client, settings: &AppSettings) -> Result<TokenInfo> {
    let Some(mut token) = load_token()? else {
        return Err(AppError::Auth(
            "Not signed in. Connect Microsoft Teams first.".into(),
        ));
    };
    if !token.expires_within(Duration::minutes(2)) {
        return Ok(token);
    }
    let Some(refresh_token) = token.refresh_token.clone() else {
        return Err(AppError::Auth(
            "The Microsoft session expired and has no refresh token. Sign in again.".into(),
        ));
    };

    let refresh_client_id = token
        .client_id
        .clone()
        .unwrap_or_else(|| settings.effective_client_id());
    let refresh_tenant_id = token
        .tenant_id
        .clone()
        .unwrap_or_else(|| settings.tenant_id.clone());
    let token_url =
        format!("https://login.microsoftonline.com/{refresh_tenant_id}/oauth2/v2.0/token");
    let scope = token
        .scope
        .clone()
        .unwrap_or_else(|| GRAPH_SCOPES.to_string());
    let response = http
        .post(token_url)
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", refresh_client_id.as_str()),
            ("refresh_token", refresh_token.as_str()),
            ("scope", scope.as_str()),
        ])
        .send()
        .await
        .map_err(|error| {
            AppError::Network(format!("Could not refresh the Microsoft session: {error}"))
        })?;

    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Auth(format!(
            "The Microsoft session could not be refreshed; sign in again. {}",
            oauth_error_message(&body)
        )));
    }
    let refreshed: MsTokenResponse = serde_json::from_str(&body).map_err(|error| {
        AppError::Auth(format!(
            "Could not parse Microsoft's refresh response: {error}"
        ))
    })?;
    let previous_refresh = token.refresh_token.clone();
    let mut refreshed = refreshed.into_token_info(&refresh_client_id, &refresh_tenant_id);
    if refreshed.refresh_token.is_none() {
        refreshed.refresh_token = previous_refresh;
    }
    if refreshed.scope.is_none() {
        refreshed.scope = token.scope.take();
    }
    if refreshed.client_id.is_none() {
        refreshed.client_id = Some(refresh_client_id);
    }
    if refreshed.tenant_id.is_none() {
        refreshed.tenant_id = Some(refresh_tenant_id);
    }
    store_token(&refreshed)?;
    Ok(refreshed)
}

pub fn auth_state(settings: &AppSettings, pending_device_login: bool) -> AuthState {
    let token = load_token().ok().flatten();
    AuthState {
        signed_in: token.is_some(),
        user_label: token
            .as_ref()
            .and_then(TokenInfo::unverified_claims)
            .and_then(|claims| claims.user_label()),
        expires_at: token.as_ref().and_then(|token| token.expires_at),
        scope: token.as_ref().and_then(|token| token.scope.clone()),
        client_id: settings.effective_client_id(),
        tenant_id: settings.tenant_id.clone(),
        uses_builtin_client: settings.uses_builtin_client(),
        pending_device_login,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_response_computes_expiry() {
        let response = MsTokenResponse {
            access_token: "token".into(),
            token_type: "Bearer".into(),
            expires_in: Some(60),
            scope: None,
            refresh_token: None,
        };
        let token = response.into_token_info("client", "tenant");
        assert!(token.expires_at.is_some());
        assert!(!token.expires_within(Duration::seconds(30)));
        assert!(token.expires_within(Duration::minutes(2)));
    }

    #[test]
    fn device_code_response_uses_microsoft_snake_case() {
        let response: DeviceCodeResponse = serde_json::from_str(
            r#"{
                "device_code": "device",
                "user_code": "ABCD-EFGH",
                "verification_uri": "https://microsoft.com/devicelogin",
                "expires_in": 900,
                "interval": 5
            }"#,
        )
        .unwrap();
        assert_eq!(response.user_code, "ABCD-EFGH");
        assert_eq!(
            response.verification_uri,
            "https://microsoft.com/devicelogin"
        );
        assert_eq!(response.expires_in, Some(900));
    }

    #[test]
    fn token_claims_use_jwt_snake_case() {
        let claims: TokenClaims = serde_json::from_str(
            r#"{"name":"Example User","preferred_username":"user@example.com"}"#,
        )
        .unwrap();
        assert_eq!(claims.user_label().as_deref(), Some("Example User"));
    }
}
