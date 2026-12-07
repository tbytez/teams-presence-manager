use std::collections::BTreeMap;

use chrono::{Datelike, Duration, LocalResult, NaiveDate, NaiveDateTime, TimeZone};
use chrono_tz::Tz;
use serde::Serialize;

use crate::error::{AppError, Result};
use crate::settings::{PrayerSettings, parse_timezone};

const RISE_SET_ANGLE: f64 = 0.833;

#[derive(Debug, Clone)]
pub struct DailyPrayerTimes {
    pub times: BTreeMap<String, chrono::DateTime<Tz>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrayerTimeInfo {
    pub prayer: String,
    pub display_name: String,
    pub time: String,
    pub local_time: String,
    pub enabled: bool,
    pub offset_minutes: i32,
    pub duration_minutes: u32,
}

pub fn compute_prayer_times(
    date: NaiveDate,
    settings: &PrayerSettings,
) -> Result<DailyPrayerTimes> {
    let timezone = parse_timezone(&settings.time_zone)?;
    let mut hours = initial_times();
    let julian_date = julian(date) - settings.longitude / (15.0 * 24.0);

    for _ in 0..2 {
        hours = compute_once(julian_date, settings, &hours)?;
    }

    adjust_high_latitudes(&mut hours, settings);
    if ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"]
        .iter()
        .any(|prayer| !hours[*prayer].is_finite())
    {
        return Err(AppError::Prayer(
            "The sun does not reach one of these angles at this location and date. Adjust the high-latitude rule or location.".into(),
        ));
    }
    hours.insert(
        "dhuhr".to_string(),
        hours["dhuhr"] + f64::from(settings.dhuhr_adjustment_minutes) / 60.0,
    );
    hours.insert(
        "maghrib".to_string(),
        hours["sunset"] + f64::from(settings.maghrib_offset_minutes) / 60.0,
    );
    if settings.isha_interval_minutes > 0 {
        hours.insert(
            "isha".to_string(),
            hours["maghrib"] + f64::from(settings.isha_interval_minutes) / 60.0,
        );
    }

    let offset_hours = timezone_offset_hours_at_noon(date, timezone);
    let mut times = BTreeMap::new();
    for prayer in ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"] {
        let hour = hours[prayer] + offset_hours - settings.longitude / 15.0;
        let Some(datetime) = local_datetime_from_hour(date, hour, timezone) else {
            return Err(AppError::Prayer(format!(
                "Could not represent {prayer} on {date} in {}",
                settings.time_zone
            )));
        };
        times.insert(prayer.to_string(), datetime);
    }

    Ok(DailyPrayerTimes { times })
}

fn initial_times() -> BTreeMap<String, f64> {
    [
        ("fajr", 5.0),
        ("sunrise", 6.0),
        ("dhuhr", 12.0),
        ("asr", 13.0),
        ("sunset", 18.0),
        ("maghrib", 18.0),
        ("isha", 18.0),
    ]
    .into_iter()
    .map(|(name, hour)| (name.to_string(), hour))
    .collect()
}

fn compute_once(
    julian_date: f64,
    settings: &PrayerSettings,
    times: &BTreeMap<String, f64>,
) -> Result<BTreeMap<String, f64>> {
    let latitude = settings.latitude;
    let mut output = times.clone();

    output.insert(
        "fajr".to_string(),
        sun_angle_time(
            julian_date,
            latitude,
            settings.fajr_angle,
            times["fajr"],
            Direction::BeforeNoon,
        )?,
    );
    output.insert(
        "sunrise".to_string(),
        sun_angle_time(
            julian_date,
            latitude,
            RISE_SET_ANGLE,
            times["sunrise"],
            Direction::BeforeNoon,
        )?,
    );
    output.insert("dhuhr".to_string(), mid_day(julian_date, times["dhuhr"]));
    output.insert(
        "asr".to_string(),
        asr_time(
            julian_date,
            latitude,
            settings.asr_shadow_factor,
            times["asr"],
        )?,
    );
    output.insert(
        "sunset".to_string(),
        sun_angle_time(
            julian_date,
            latitude,
            RISE_SET_ANGLE,
            times["sunset"],
            Direction::AfterNoon,
        )?,
    );
    output.insert("maghrib".to_string(), output["sunset"]);
    output.insert(
        "isha".to_string(),
        sun_angle_time(
            julian_date,
            latitude,
            settings.isha_angle,
            times["isha"],
            Direction::AfterNoon,
        )?,
    );

    Ok(output)
}

fn mid_day(julian_date: f64, time: f64) -> f64 {
    let equation = sun_position(julian_date + time / 24.0).equation;
    fix_hour(12.0 - equation)
}

#[derive(Debug, Clone, Copy)]
enum Direction {
    BeforeNoon,
    AfterNoon,
}

fn sun_angle_time(
    julian_date: f64,
    latitude: f64,
    angle: f64,
    time: f64,
    direction: Direction,
) -> Result<f64> {
    let declination = sun_position(julian_date + time / 24.0).declination;
    let noon = mid_day(julian_date, time);
    let numerator = -sin_deg(angle) - sin_deg(declination) * sin_deg(latitude);
    let denominator = cos_deg(declination) * cos_deg(latitude);
    if denominator.abs() < f64::EPSILON {
        return Err(AppError::Prayer(
            "Invalid latitude/declination combination while calculating prayer times".into(),
        ));
    }
    let cosine = numerator / denominator;
    if !(-1.0..=1.0).contains(&cosine) {
        return Ok(f64::NAN);
    }
    let hour_angle = cosine.acos().to_degrees() / 15.0;
    Ok(match direction {
        Direction::BeforeNoon => noon - hour_angle,
        Direction::AfterNoon => noon + hour_angle,
    })
}

fn asr_time(julian_date: f64, latitude: f64, shadow_factor: u8, time: f64) -> Result<f64> {
    let declination = sun_position(julian_date + time / 24.0).declination;
    let tangent = (latitude - declination).abs().to_radians().tan();
    let angle_radians = (f64::from(shadow_factor) + tangent).atan();
    let angle = -(90.0 - angle_radians.to_degrees());
    sun_angle_time(julian_date, latitude, angle, time, Direction::AfterNoon)
}

struct SunPosition {
    declination: f64,
    equation: f64,
}

/// Approximate solar declination and equation of time used by the public-domain
/// PrayTimes algorithm (itself based on the US Naval Observatory approximation).
fn sun_position(julian: f64) -> SunPosition {
    let days = julian - 2_451_545.0;
    let mean_anomaly = fix_angle(357.529 + 0.98560028 * days);
    let mean_longitude = fix_angle(280.459 + 0.98564736 * days);
    let ecliptic_longitude = fix_angle(
        mean_longitude + 1.915 * sin_deg(mean_anomaly) + 0.020 * sin_deg(2.0 * mean_anomaly),
    );
    let obliquity = 23.439 - 0.00000036 * days;

    let right_ascension = atan2_deg(
        cos_deg(obliquity) * sin_deg(ecliptic_longitude),
        cos_deg(ecliptic_longitude),
    ) / 15.0;
    let equation = mean_longitude / 15.0 - fix_hour(right_ascension);
    let declination = asin_deg(sin_deg(obliquity) * sin_deg(ecliptic_longitude));

    SunPosition {
        declination,
        equation,
    }
}

fn julian(date: NaiveDate) -> f64 {
    let mut year = date.year();
    let mut month = date.month() as i32;
    let day = f64::from(date.day());
    if month <= 2 {
        year -= 1;
        month += 12;
    }
    let a = year / 100;
    let b = 2 - a + a / 4;
    (365.25 * f64::from(year + 4716)).floor()
        + (30.6001 * f64::from(month + 1)).floor()
        + day
        + f64::from(b)
        - 1524.5
}

fn adjust_high_latitudes(times: &mut BTreeMap<String, f64>, settings: &PrayerSettings) {
    if settings.high_latitude_rule == "none" {
        return;
    }
    let night = time_difference(times["sunset"], times["sunrise"]);
    if !night.is_finite() || night <= 0.0 {
        return;
    }

    let portion = |angle: f64| -> f64 {
        match settings.high_latitude_rule.as_str() {
            "seventhOfNight" => 1.0 / 7.0,
            "twilightAngle" => angle / 60.0,
            _ => 0.5,
        }
    };

    let fajr_diff = portion(settings.fajr_angle) * night;
    if !times["fajr"].is_finite() || time_difference(times["fajr"], times["sunrise"]) > fajr_diff {
        times.insert("fajr".to_string(), times["sunrise"] - fajr_diff);
    }

    if settings.isha_interval_minutes == 0 {
        let isha_diff = portion(settings.isha_angle) * night;
        if !times["isha"].is_finite() || time_difference(times["sunset"], times["isha"]) > isha_diff
        {
            times.insert("isha".to_string(), times["sunset"] + isha_diff);
        }
    }
}

fn timezone_offset_hours_at_noon(date: NaiveDate, timezone: Tz) -> f64 {
    let local_noon = date.and_hms_opt(12, 0, 0).expect("valid noon");
    let local = match timezone.from_local_datetime(&local_noon) {
        LocalResult::Single(value) => value,
        LocalResult::Ambiguous(first, _) => first,
        LocalResult::None => return 2.0,
    };
    let utc_naive = local.naive_utc();
    (local_noon - utc_naive).num_seconds() as f64 / 3600.0
}

fn local_datetime_from_hour(
    date: NaiveDate,
    hour: f64,
    timezone: Tz,
) -> Option<chrono::DateTime<Tz>> {
    if !hour.is_finite() {
        return None;
    }
    let milliseconds = (hour * 3_600_000.0).round() as i64;
    let midnight: NaiveDateTime = date.and_hms_opt(0, 0, 0)?;
    let naive = midnight + Duration::milliseconds(milliseconds);
    match timezone.from_local_datetime(&naive) {
        LocalResult::Single(value) => Some(value),
        LocalResult::Ambiguous(first, _) => Some(first),
        LocalResult::None => {
            // Prayer times do not normally fall inside a DST gap, but move forward out of it if they do.
            for minutes in 1..=120 {
                let shifted = naive + Duration::minutes(minutes);
                if let LocalResult::Single(value) | LocalResult::Ambiguous(value, _) =
                    timezone.from_local_datetime(&shifted)
                {
                    return Some(value);
                }
            }
            None
        }
    }
}

fn time_difference(start: f64, end: f64) -> f64 {
    fix_hour(end - start)
}

fn fix_angle(value: f64) -> f64 {
    let mut value = value % 360.0;
    if value < 0.0 {
        value += 360.0;
    }
    value
}

fn fix_hour(value: f64) -> f64 {
    let mut value = value % 24.0;
    if value < 0.0 {
        value += 24.0;
    }
    value
}

fn sin_deg(value: f64) -> f64 {
    value.to_radians().sin()
}

fn cos_deg(value: f64) -> f64 {
    value.to_radians().cos()
}

fn asin_deg(value: f64) -> f64 {
    value.asin().to_degrees()
}

fn atan2_deg(y: f64, x: f64) -> f64 {
    y.atan2(x).to_degrees()
}

pub fn prayer_time_infos(
    date: NaiveDate,
    settings: &PrayerSettings,
) -> Result<Vec<PrayerTimeInfo>> {
    let times = compute_prayer_times(date, settings)?;
    let mut output = Vec::new();
    for prayer in ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"] {
        let Some(time) = times.times.get(prayer) else {
            continue;
        };
        let automation = settings.prayers.iter().find(|item| item.prayer == prayer);
        output.push(PrayerTimeInfo {
            prayer: prayer.to_string(),
            display_name: crate::settings::display_prayer(prayer),
            time: time.with_timezone(&chrono::Utc).to_rfc3339(),
            local_time: time.format("%H:%M").to_string(),
            enabled: automation.is_some_and(|item| item.enabled),
            offset_minutes: automation.map_or(0, |item| item.offset_minutes),
            duration_minutes: automation.map_or(0, |item| item.duration_minutes),
        });
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cairo(date: NaiveDate) -> DailyPrayerTimes {
        compute_prayer_times(date, &PrayerSettings::default()).unwrap()
    }

    fn minutes_after_midnight(datetime: &chrono::DateTime<Tz>) -> i64 {
        datetime.hour() as i64 * 60 + i64::from(datetime.minute())
    }

    use chrono::Timelike;

    #[test]
    fn cairo_winter_times_match_egyptian_method_within_two_minutes() {
        // Reference values returned by api.aladhan.com for Cairo on 2026-12-06,
        // method 5 (Egyptian General Authority of Survey): 05:05, 06:37, 11:46,
        // 14:37, 16:55, 18:17.
        let times = cairo(NaiveDate::from_ymd_opt(2026, 12, 6).unwrap());
        let expectations = [
            ("fajr", 5 * 60 + 5),
            ("sunrise", 6 * 60 + 37),
            ("dhuhr", 11 * 60 + 46),
            ("asr", 14 * 60 + 37),
            ("maghrib", 16 * 60 + 55),
            ("isha", 18 * 60 + 17),
        ];
        for (prayer, expected) in expectations {
            let actual = minutes_after_midnight(&times.times[prayer]);
            assert!(
                (actual - expected).abs() <= 2,
                "{prayer}: actual {actual}, expected {expected}"
            );
        }
    }

    #[test]
    fn cairo_summer_times_are_in_dst_when_applicable() {
        let times = cairo(NaiveDate::from_ymd_opt(2026, 7, 15).unwrap());
        let dhuhr = minutes_after_midnight(&times.times["dhuhr"]);
        // Cairo DST is UTC+3 in July, so solar noon is close to but before 13:00.
        assert!((11 * 60 + 30..=13 * 60 + 10).contains(&dhuhr));
    }
}
