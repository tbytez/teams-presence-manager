//! Reads the user's own status from the log files the Teams client writes
//! locally, which unlike its window can be read without disturbing anything.
//!
//! The format is undocumented, so every surprise yields `None` and the caller
//! falls back to the window. Only the status word and the number of active
//! calls are extracted; nothing else in the log is kept.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};

use crate::graph::PresenceInfo;

const PRESENCE_MARKER: &str = "UserDataCrossCloudModule: Received Action: UserPresenceAction:";
const CALL_ACTIVE_MARKER: &str = "TeamsCallTracker: Call became active:";
const CALL_ENDED_MARKER: &str = "TeamsCallTracker: Call ended:";
/// Teams starts a new file at about 2 MB; the last status can be a file back.
const MAX_FILES: usize = 3;
const MAX_BYTES_PER_FILE: u64 = 8 * 1024 * 1024;
/// A running client logs constantly. A quiet log means Teams was closed, or
/// moved its logs, and the last status in it can no longer be trusted.
const MAX_SILENCE_MINUTES: i64 = 10;

/// The user's status according to the log, if it is recent and unambiguous.
pub fn read_presence() -> Option<PresenceInfo> {
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
    let directory = local.join("Packages/MSTeams_8wekyb3d8bbwe/LocalCache/Microsoft/MSTeams/Logs");
    let (availability, activity) = parse(&recent_text(&directory)?, Utc::now())?;
    Some(PresenceInfo {
        id: None,
        availability: Some(availability.to_string()),
        activity: Some(activity.to_string()),
        status_message: None,
    })
}

/// The newest log files, joined oldest first.
fn recent_text(directory: &Path) -> Option<String> {
    let mut names: Vec<String> = fs::read_dir(directory)
        .ok()?
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_log_name(name))
        .collect();
    // Names carry their creation time, so they sort chronologically.
    names.sort();
    let mut text = String::new();
    for name in &names[names.len().saturating_sub(MAX_FILES)..] {
        text.push_str(&read_tail(&directory.join(name)).ok()?);
        text.push('\n');
    }
    Some(text)
}

/// `MSTeams_2026-12-22_09-15-01.00.log`, but not `MSTeams_debug.log`.
fn is_log_name(name: &str) -> bool {
    name.strip_suffix(".log")
        .and_then(|stem| stem.strip_prefix("MSTeams_"))
        .is_some_and(|rest| rest.starts_with(|first: char| first.is_ascii_digit()))
}

fn read_tail(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(MAX_BYTES_PER_FILE)))?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES_PER_FILE).read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Availability and activity, in the same terms as the profile button.
fn parse(text: &str, now: DateTime<Utc>) -> Option<(&'static str, &'static str)> {
    let mut account: Option<&str> = None;
    let mut token: Option<&str> = None;
    let mut active_calls = 0;
    for line in text.lines() {
        if let Some((_, record)) = line.split_once(PRESENCE_MARKER) {
            // Two signed-in clouds report separately, and nothing tells which
            // one the window shows.
            let context = word_after(record, "cloud_context: ");
            if account.is_some() && account != context {
                return None;
            }
            account = context;
            token = word_after(record, "availability: ");
        } else if let Some((_, record)) = line.split_once(CALL_ACTIVE_MARKER) {
            active_calls = count_after(record, "(total: ").unwrap_or(1);
        } else if let Some((_, record)) = line.split_once(CALL_ENDED_MARKER) {
            active_calls = count_after(record, "(remaining: ").unwrap_or(0);
        }
    }

    let last_entry = text
        .lines()
        .rev()
        .find_map(|line| DateTime::parse_from_rfc3339(line.split_once(' ')?.0).ok())?;
    if now - last_entry.with_timezone(&Utc) > Duration::minutes(MAX_SILENCE_MINUTES) {
        return None;
    }

    let availability = match token? {
        "Available" | "AvailableIdle" => "Available",
        "Busy" | "BusyIdle" => "Busy",
        "DoNotDisturb" => "DoNotDisturb",
        "BeRightBack" => "BeRightBack",
        "Away" => "Away",
        "Offline" => "Offline",
        _ => return None,
    };
    let in_call = active_calls > 0 && matches!(availability, "Busy" | "DoNotDisturb");
    Some((availability, if in_call { "InACall" } else { availability }))
}

fn word_after<'a>(record: &'a str, field: &str) -> Option<&'a str> {
    let (_, rest) = record.split_once(field)?;
    rest.split([',', '}', ' ', '\r'])
        .next()
        .filter(|word| !word.is_empty())
}

fn count_after(record: &str, field: &str) -> Option<u32> {
    let (_, rest) = record.split_once(field)?;
    rest.split(')').next()?.trim().parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: &str = "https://teams.microsoft.com";

    fn line(time: &str, message: &str) -> String {
        format!("2026-12-22T{time}.585759+02:00 0x00005860 <INFO> {message}\r\n")
    }

    fn presence(time: &str, account: &str, token: &str) -> String {
        line(
            time,
            &format!(
                "native_modules::UserDataCrossCloudModule: Received Action: UserPresenceAction: {{cloud_context: {account}, availability: {token}}}"
            ),
        )
    }

    fn at(time: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(&format!("2026-12-22T{time}+02:00"))
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn last_status_wins_and_other_lines_are_ignored() {
        let text = presence("09:00:00", WORK, "Available")
            + &presence("09:01:00", WORK, "BusyIdle")
            + &line(
                "09:02:00",
                "native_modules::UserDataCrossCloudModule: BroadcastGlobalState: { availability: Away }",
            );
        assert_eq!(parse(&text, at("09:03:00")), Some(("Busy", "Busy")));
    }

    #[test]
    fn active_calls_are_told_apart_from_a_chosen_busy() {
        let mut text = presence("09:00:00", WORK, "Busy")
            + &line(
                "09:00:01",
                "TeamsCallTracker: Call became active: abc (total: 1)",
            );
        assert_eq!(parse(&text, at("09:01:00")), Some(("Busy", "InACall")));
        text += &line(
            "09:01:00",
            "TeamsCallTracker: Call ended: abc (remaining: 0)",
        );
        assert_eq!(parse(&text, at("09:02:00")), Some(("Busy", "Busy")));
    }

    #[test]
    fn unreliable_logs_yield_nothing() {
        let busy = presence("09:00:00", WORK, "Busy");
        // Teams stopped logging.
        assert_eq!(parse(&busy, at("09:11:00")), None);
        // Unknown or missing status.
        assert_eq!(
            parse(
                &presence("09:00:00", WORK, "PresenceUnknown"),
                at("09:01:00")
            ),
            None
        );
        assert_eq!(
            parse(&line("09:00:00", "something else"), at("09:01:00")),
            None
        );
        assert_eq!(parse("", at("09:01:00")), None);
        // Two accounts.
        let two = busy + &presence("09:00:30", "https://teams.live.com", "Available");
        assert_eq!(parse(&two, at("09:01:00")), None);
    }

    #[test]
    fn status_is_found_across_rotated_files() {
        let directory = tempfile::tempdir().unwrap();
        let write = |name: &str, text: &str| fs::write(directory.path().join(name), text).unwrap();
        write(
            "MSTeams_2026-12-22_08-00-00.00.log",
            &presence("08:30:00", WORK, "DoNotDisturb"),
        );
        write(
            "MSTeams_2026-12-22_09-00-00.01.log",
            &line("09:00:00", "started"),
        );
        write("MSTeams_debug.log", &presence("09:00:00", WORK, "Away"));
        let text = recent_text(directory.path()).unwrap();
        assert_eq!(
            parse(&text, at("09:01:00")),
            Some(("DoNotDisturb", "DoNotDisturb"))
        );
        assert!(recent_text(&directory.path().join("missing")).is_none());
    }
}
