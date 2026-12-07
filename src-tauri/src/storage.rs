use std::fs;
use std::path::PathBuf;

use serde::{Serialize, de::DeserializeOwned};

use crate::error::{AppError, Result};
use crate::settings::{AppSettings, SETTINGS_FILE};

pub fn app_config_dir() -> Result<PathBuf> {
    let base = dirs::config_dir().ok_or_else(|| {
        AppError::Settings("Could not determine the operating system config directory".into())
    })?;
    let dir = base.join("teams-prayer-presence");
    fs::create_dir_all(&dir).map_err(|error| {
        AppError::Settings(format!(
            "Could not create config directory {}: {error}",
            dir.display()
        ))
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    Ok(dir)
}

pub fn settings_path() -> Result<PathBuf> {
    Ok(app_config_dir()?.join(SETTINGS_FILE))
}

pub fn load_json_file<T>(path: &PathBuf) -> Result<Option<T>>
where
    T: DeserializeOwned,
{
    match fs::read_to_string(path) {
        Ok(contents) => serde_json::from_str(&contents).map(Some).map_err(|error| {
            AppError::Settings(format!("Could not parse {}: {error}", path.display()))
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(AppError::Settings(format!(
            "Could not read {}: {error}",
            path.display()
        ))),
    }
}

pub fn save_json_file<T>(path: &PathBuf, value: &T) -> Result<()>
where
    T: Serialize,
{
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Settings(format!("{} has no parent directory", path.display())))?;
    fs::create_dir_all(parent)?;
    let serialized = serde_json::to_string_pretty(value)?;
    let temporary = parent.join(format!(
        ".{}.{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("settings"),
        std::process::id()
    ));

    let write_result = (|| -> Result<()> {
        use std::io::Write;
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|error| {
            AppError::Settings(format!(
                "Could not create temporary file {}: {error}",
                temporary.display()
            ))
        })?;
        file.write_all(serialized.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|error| {
                AppError::Settings(format!(
                    "Could not write temporary file {}: {error}",
                    temporary.display()
                ))
            })?;
        drop(file);
        fs::rename(&temporary, path).map_err(|error| {
            AppError::Settings(format!("Could not replace {}: {error}", path.display()))
        })?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    write_result
}

pub fn load_settings() -> Result<AppSettings> {
    let path = settings_path()?;
    let loaded: Option<AppSettings> = load_json_file(&path)?;
    let settings = loaded.unwrap_or_default().normalized();
    settings.validate()?;
    Ok(settings)
}

pub fn save_settings(settings: &AppSettings) -> Result<()> {
    let normalized = settings.clone().normalized();
    normalized.validate()?;
    save_json_file(&settings_path()?, &normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_round_trip_uses_atomic_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("test.json").to_path_buf();
        save_json_file(&path, &serde_json::json!({"ok": true})).unwrap();
        let value: serde_json::Value = load_json_file(&path).unwrap().unwrap();
        assert_eq!(value["ok"], true);
    }
}
