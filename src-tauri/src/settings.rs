use chrono::{NaiveDate, NaiveTime};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, Result};

pub const DEFAULT_PUBLIC_CLIENT_ID: &str = "fba1b5d0-fdd0-4fe2-9729-9ccdc38f9595";
pub const DEFAULT_TENANT_ID: &str = "organizations";
pub const GRAPH_SCOPES: &str = "User.Read Presence.Read Presence.ReadWrite offline_access";
pub const SETTINGS_FILE: &str = "settings.json";
pub const RUNTIME_FILE: &str = "runtime.json";

pub const PRESENCE_PAIRS: [(&str, &str, &str); 6] = [
    ("Available", "Available", "Available"),
    ("Busy", "InACall", "Busy"),
    ("Busy", "InAConferenceCall", "Busy (conference call)"),
    ("BeRightBack", "BeRightBack", "Be right back"),
    ("Away", "Away", "Away"),
    ("DoNotDisturb", "Presenting", "Do not disturb"),
];

pub const VALID_DAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
pub const PRAYER_ORDER: [&str; 6] = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PresenceBackend {
    /// Microsoft Graph; needs a sign-in and, in many tenants, admin consent.
    Graph,
    /// The status menu of the locally running Teams app; no sign-in.
    TeamsApp,
}

impl PresenceBackend {
    fn graph() -> Self {
        Self::Graph
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub schema_version: u32,
    /// How presence is written. Settings saved before this existed used Graph.
    #[serde(default = "PresenceBackend::graph")]
    pub presence_backend: PresenceBackend,
    /// Blank or null means the convenience public client used by ms-teams-cli.
    pub client_id: Option<String>,
    pub tenant_id: String,
    pub scheduler_enabled: bool,
    pub time_zone: String,
    pub refresh_seconds: u64,
    pub outside_schedule_action: String,
    pub outside_availability: String,
    pub outside_activity: String,
    pub fixed_rules: Vec<FixedRule>,
    pub prayer: PrayerSettings,
    /// False until the user finishes or skips the first-run setup wizard.
    pub onboarding_completed: bool,
    /// Tick Teams' "show when people message me" box when writing messages.
    #[serde(default = "default_true")]
    pub show_message_when_messaged: bool,
}

fn default_true() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
            // New Windows installs work without any sign-in or tenant consent.
            presence_backend: if cfg!(windows) {
                PresenceBackend::TeamsApp
            } else {
                PresenceBackend::Graph
            },
            client_id: None,
            tenant_id: DEFAULT_TENANT_ID.to_string(),
            scheduler_enabled: false,
            time_zone: detect_time_zone(),
            refresh_seconds: 240,
            outside_schedule_action: "clear".to_string(),
            outside_availability: "Away".to_string(),
            outside_activity: "Away".to_string(),
            fixed_rules: vec![FixedRule::example()],
            prayer: PrayerSettings::default(),
            onboarding_completed: false,
            show_message_when_messaged: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FixedRule {
    pub id: String,
    pub enabled: bool,
    pub name: String,
    pub days: Vec<String>,
    /// Optional YYYY-MM-DD date. When set, the rule runs once on that date instead of repeating weekly.
    pub date: Option<String>,
    pub start_time: String,
    pub duration_minutes: u32,
    pub availability: String,
    pub activity: String,
    pub status_message: Option<String>,
    pub priority: i32,
}

impl Default for FixedRule {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            enabled: true,
            name: "New schedule".to_string(),
            days: vec![
                "mon".into(),
                "tue".into(),
                "wed".into(),
                "thu".into(),
                "fri".into(),
            ],
            date: None,
            start_time: "09:00".to_string(),
            duration_minutes: 480,
            availability: "Available".to_string(),
            activity: "Available".to_string(),
            status_message: None,
            priority: 50,
        }
    }
}

impl FixedRule {
    fn example() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            enabled: false,
            name: "Example: work hours".to_string(),
            status_message: Some("Working, back around {end}".to_string()),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrayerSettings {
    pub enabled: bool,
    pub latitude: f64,
    pub longitude: f64,
    pub time_zone: String,
    pub method: String,
    pub fajr_angle: f64,
    pub isha_angle: f64,
    /// Zero means use the Isha angle. Positive values mean minutes after Maghrib.
    pub isha_interval_minutes: u32,
    pub maghrib_offset_minutes: i32,
    pub asr_shadow_factor: u8,
    pub high_latitude_rule: String,
    pub dhuhr_adjustment_minutes: i32,
    pub prayers: Vec<PrayerAutomation>,
}

impl Default for PrayerSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            latitude: 30.0444,
            longitude: 31.2357,
            time_zone: "Africa/Cairo".to_string(),
            method: "egypt".to_string(),
            fajr_angle: 19.5,
            isha_angle: 17.5,
            isha_interval_minutes: 0,
            maghrib_offset_minutes: 0,
            asr_shadow_factor: 1,
            high_latitude_rule: "middleOfNight".to_string(),
            dhuhr_adjustment_minutes: 0,
            prayers: default_prayer_automation(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrayerAutomation {
    pub prayer: String,
    pub enabled: bool,
    pub offset_minutes: i32,
    pub duration_minutes: u32,
    pub availability: String,
    pub activity: String,
    pub status_message: Option<String>,
    pub priority: i32,
}

impl Default for PrayerAutomation {
    fn default() -> Self {
        Self {
            prayer: "fajr".to_string(),
            enabled: true,
            offset_minutes: 0,
            duration_minutes: 25,
            availability: "DoNotDisturb".to_string(),
            activity: "Presenting".to_string(),
            status_message: Some("{prayer} prayer, back around {end}".to_string()),
            priority: 80,
        }
    }
}

fn default_prayer_automation() -> Vec<PrayerAutomation> {
    PRAYER_ORDER
        .iter()
        .map(|prayer| {
            let mut item = PrayerAutomation {
                prayer: (*prayer).to_string(),
                ..PrayerAutomation::default()
            };
            match *prayer {
                "fajr" => {
                    item.duration_minutes = 20;
                }
                "sunrise" => {
                    item.enabled = false;
                    item.duration_minutes = 15;
                    item.status_message = Some("Sunrise, back around {end}".to_string());
                }
                "dhuhr" => {
                    item.duration_minutes = 30;
                }
                "asr" => {
                    item.duration_minutes = 25;
                }
                "maghrib" => {
                    item.duration_minutes = 25;
                }
                "isha" => {
                    item.duration_minutes = 30;
                }
                _ => {}
            }
            item
        })
        .collect()
}

impl AppSettings {
    pub fn effective_client_id(&self) -> String {
        self.client_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(DEFAULT_PUBLIC_CLIENT_ID)
            .to_string()
    }

    pub fn uses_builtin_client(&self) -> bool {
        self.client_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .is_none()
    }

    pub fn normalized(mut self) -> Self {
        self.tenant_id = self.tenant_id.trim().to_string();
        if self.tenant_id.is_empty() {
            self.tenant_id = DEFAULT_TENANT_ID.to_string();
        }
        self.client_id = self.client_id.and_then(|id| {
            let trimmed = id.trim().to_string();
            (!trimmed.is_empty()).then_some(trimmed)
        });
        self.prayer.normalize();
        for rule in &mut self.fixed_rules {
            if rule.id.trim().is_empty() {
                rule.id = Uuid::new_v4().to_string();
            }
            rule.name = rule.name.trim().to_string();
            rule.days = normalize_days(&rule.days);
            rule.date = rule.date.take().and_then(|date| {
                let trimmed = date.trim().to_string();
                (!trimmed.is_empty()).then_some(trimmed)
            });
            rule.status_message = normalize_optional_message(rule.status_message.take());
        }
        self
    }

    pub fn validate(&self) -> Result<()> {
        if let Some(client_id) = &self.client_id {
            Uuid::parse_str(client_id).map_err(|_| {
                AppError::InvalidInput("The Azure application (client) ID must be a GUID".into())
            })?;
        }
        if self.tenant_id.trim().is_empty() {
            return Err(AppError::InvalidInput("Tenant ID cannot be empty".into()));
        }
        parse_timezone(&self.time_zone)?;
        if !(60..=270).contains(&self.refresh_seconds) {
            return Err(AppError::InvalidInput(
                "Presence refresh interval must be between 60 and 270 seconds".into(),
            ));
        }
        match self.outside_schedule_action.as_str() {
            "clear" => {}
            "set" => validate_presence_pair(&self.outside_availability, &self.outside_activity)?,
            other => {
                return Err(AppError::InvalidInput(format!(
                    "Unknown outside-schedule action '{other}'"
                )));
            }
        }

        for rule in &self.fixed_rules {
            validate_fixed_rule(rule)?;
        }
        self.prayer.validate()?;
        Ok(())
    }
}

impl PrayerSettings {
    pub fn normalize(&mut self) {
        self.time_zone = self.time_zone.trim().to_string();
        if self.time_zone.is_empty() {
            self.time_zone = "Africa/Cairo".to_string();
        }
        let mut normalized = Vec::new();
        for prayer in PRAYER_ORDER {
            let existing = self
                .prayers
                .iter()
                .find(|item| item.prayer.eq_ignore_ascii_case(prayer));
            let mut item = existing.cloned().unwrap_or_else(|| PrayerAutomation {
                prayer: prayer.to_string(),
                ..PrayerAutomation::default()
            });
            item.prayer = prayer.to_string();
            item.status_message = normalize_optional_message(item.status_message.take());
            normalized.push(item);
        }
        self.prayers = normalized;
    }

    pub fn validate(&self) -> Result<()> {
        parse_timezone(&self.time_zone)?;
        if !(-90.0..=90.0).contains(&self.latitude) {
            return Err(AppError::InvalidInput(
                "Latitude must be between -90 and 90".into(),
            ));
        }
        if !(-180.0..=180.0).contains(&self.longitude) {
            return Err(AppError::InvalidInput(
                "Longitude must be between -180 and 180".into(),
            ));
        }
        if !(1.0..=30.0).contains(&self.fajr_angle) || !(1.0..=30.0).contains(&self.isha_angle) {
            return Err(AppError::InvalidInput(
                "Fajr and Isha angles must be between 1° and 30°".into(),
            ));
        }
        if self.isha_interval_minutes > 240 {
            return Err(AppError::InvalidInput(
                "Isha interval must be at most 240 minutes".into(),
            ));
        }
        if !(1..=2).contains(&self.asr_shadow_factor) {
            return Err(AppError::InvalidInput(
                "Asr shadow factor must be 1 (standard) or 2 (Hanafi)".into(),
            ));
        }
        if !matches!(
            self.high_latitude_rule.as_str(),
            "none" | "middleOfNight" | "seventhOfNight" | "twilightAngle"
        ) {
            return Err(AppError::InvalidInput(
                "High latitude rule must be none, middleOfNight, seventhOfNight, or twilightAngle"
                    .into(),
            ));
        }
        for prayer in &self.prayers {
            validate_presence_pair(&prayer.availability, &prayer.activity)?;
            if !(-180..=180).contains(&prayer.offset_minutes) {
                return Err(AppError::InvalidInput(format!(
                    "{} offset must be between -180 and 180 minutes",
                    display_prayer(&prayer.prayer)
                )));
            }
            if !(5..=240).contains(&prayer.duration_minutes) {
                return Err(AppError::InvalidInput(format!(
                    "{} duration must be between 5 and 240 minutes",
                    display_prayer(&prayer.prayer)
                )));
            }
            validate_message(prayer.status_message.as_deref())?;
        }
        Ok(())
    }
}

fn validate_fixed_rule(rule: &FixedRule) -> Result<()> {
    if rule.name.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Schedule name cannot be empty".into(),
        ));
    }
    if let Some(date) = &rule.date {
        NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| {
            AppError::InvalidInput(format!(
                "'{}' specific date must use YYYY-MM-DD format",
                rule.name
            ))
        })?;
    } else if rule.days.is_empty() {
        return Err(AppError::InvalidInput(format!(
            "'{}' needs at least one active day or a specific date",
            rule.name
        )));
    }
    for day in &rule.days {
        if !VALID_DAYS.contains(&day.as_str()) {
            return Err(AppError::InvalidInput(format!(
                "'{}' has invalid day '{day}'",
                rule.name
            )));
        }
    }
    NaiveTime::parse_from_str(&rule.start_time, "%H:%M").map_err(|_| {
        AppError::InvalidInput(format!(
            "'{}' start time must use HH:MM (24-hour) format",
            rule.name
        ))
    })?;
    if !(5..=1440).contains(&rule.duration_minutes) {
        return Err(AppError::InvalidInput(format!(
            "'{}' duration must be between 5 minutes and 24 hours",
            rule.name
        )));
    }
    validate_presence_pair(&rule.availability, &rule.activity)?;
    validate_message(rule.status_message.as_deref())?;
    if !(-100..=100).contains(&rule.priority) {
        return Err(AppError::InvalidInput(format!(
            "'{}' priority must be between -100 and 100",
            rule.name
        )));
    }
    Ok(())
}

fn validate_message(message: Option<&str>) -> Result<()> {
    if let Some(message) = message
        && message.chars().count() > 280
    {
        return Err(AppError::InvalidInput(
            "Status messages must be 280 characters or fewer".into(),
        ));
    }
    Ok(())
}

pub fn validate_presence_pair(availability: &str, activity: &str) -> Result<()> {
    if PRESENCE_PAIRS
        .iter()
        .any(|(a, b, _)| *a == availability && *b == activity)
    {
        Ok(())
    } else {
        Err(AppError::InvalidInput(format!(
            "Unsupported presence combination {availability}/{activity}. Microsoft Graph documents these combinations for app sessions: Available/Available, Busy/InACall, Busy/InAConferenceCall, Away/Away, and DoNotDisturb/Presenting."
        )))
    }
}

pub fn parse_timezone(value: &str) -> Result<Tz> {
    value.parse::<Tz>().map_err(|_| {
        AppError::InvalidInput(format!(
            "Unknown IANA time zone '{value}'. Example: Africa/Cairo"
        ))
    })
}

pub fn detect_time_zone() -> String {
    let detected = iana_time_zone::get_timezone().unwrap_or_else(|_| "Africa/Cairo".to_string());
    if detected.parse::<Tz>().is_ok() {
        detected
    } else {
        "Africa/Cairo".to_string()
    }
}

fn normalize_days(days: &[String]) -> Vec<String> {
    let mut output = Vec::new();
    for valid in VALID_DAYS {
        if days.iter().any(|day| day.eq_ignore_ascii_case(valid)) {
            output.push(valid.to_string());
        }
    }
    output
}

/// Built-in messages as earlier versions saved them, joined by an em dash.
const DASHED_DEFAULTS: [&str; 5] = [
    "Working \u{2014} back around {end}",
    "Lunch \u{2014} back around {end}",
    "Focus time \u{2014} back around {end}",
    "Sunrise \u{2014} back around {end}",
    "{prayer} prayer \u{2014} back around {end}",
];

/// Trims a message and moves untouched built-in ones to their current wording.
/// Messages people wrote themselves are never reworded.
fn normalize_optional_message(message: Option<String>) -> Option<String> {
    message.and_then(|value| {
        let trimmed = value.trim();
        if DASHED_DEFAULTS.contains(&trimmed) {
            return Some(trimmed.replace(" \u{2014} ", ", "));
        }
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    })
}

pub fn presence_display(availability: &str, activity: &str) -> String {
    PRESENCE_PAIRS
        .iter()
        .find(|(a, b, _)| *a == availability && *b == activity)
        .map(|(_, _, label)| (*label).to_string())
        .unwrap_or_else(|| availability.to_string())
}

pub fn display_prayer(prayer: &str) -> String {
    match prayer {
        "fajr" => "Fajr".into(),
        "sunrise" => "Sunrise".into(),
        "dhuhr" => "Dhuhr".into(),
        "asr" => "Asr".into(),
        "maghrib" => "Maghrib".into(),
        "isha" => "Isha".into(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_saved_before_backends_existed_keep_using_graph() {
        let settings: AppSettings =
            serde_json::from_str(r#"{"tenantId":"organizations"}"#).unwrap();
        assert_eq!(settings.presence_backend, PresenceBackend::Graph);
    }

    #[test]
    fn default_settings_are_valid() {
        let settings = AppSettings::default().normalized();
        settings.validate().unwrap();
    }

    #[test]
    fn only_untouched_built_in_messages_are_reworded() {
        let mut settings = AppSettings::default();
        settings.prayer.prayers[0].status_message =
            Some("{prayer} prayer \u{2014} back around {end}".to_string());
        settings.prayer.prayers[1].status_message =
            Some("Gym \u{2014} back around {end}".to_string());
        let settings = settings.normalized();
        let message = |index: usize| settings.prayer.prayers[index].status_message.as_deref();
        assert_eq!(message(0), Some("{prayer} prayer, back around {end}"));
        assert_eq!(message(1), Some("Gym \u{2014} back around {end}"));
    }

    #[test]
    fn invalid_presence_pair_is_rejected() {
        assert!(validate_presence_pair("Busy", "Away").is_err());
        assert!(validate_presence_pair("Available", "Available").is_ok());
    }

    #[test]
    fn missing_prayers_are_restored_in_order() {
        let mut prayer = PrayerSettings::default();
        prayer.prayers.retain(|item| item.prayer == "dhuhr");
        prayer.normalize();
        assert_eq!(
            prayer
                .prayers
                .iter()
                .map(|item| item.prayer.as_str())
                .collect::<Vec<_>>(),
            PRAYER_ORDER
        );
    }
}
