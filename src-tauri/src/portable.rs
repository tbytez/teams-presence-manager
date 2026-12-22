//! The portable build: a bare executable that is run without installing. It
//! updates by replacing its own file, never by running the setup, which would
//! leave a second, installed copy behind.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{AppError, Result};

/// Key of the portable build in the update manifest.
pub const UPDATE_TARGET: &str = "windows-x86_64-portable";

/// The running executable, if this is a portable copy.
pub fn portable_executable() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    std::env::current_exe().ok().filter(|exe| is_portable(exe))
}

/// The setup always puts its uninstaller next to the app.
fn is_portable(exe: &Path) -> bool {
    !exe.with_file_name("uninstall.exe").exists()
}

fn sibling(exe: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(exe.as_os_str());
    name.push(suffix);
    name.into()
}

/// Swap in a new executable under the same name, so shortcuts and launch at
/// login keep working. Windows lets a running executable be renamed but not
/// overwritten, so the old one steps aside until the next start.
pub fn replace_executable(exe: &Path, bytes: &[u8]) -> Result<()> {
    let failed = |error: std::io::Error| {
        AppError::Update(format!(
            "Could not replace {}: {error}. Move the portable app to a folder you can write to.",
            exe.display()
        ))
    };
    let staged = sibling(exe, ".new");
    let retired = sibling(exe, ".old");
    let swap = || {
        fs::write(&staged, bytes)?;
        if retired.exists() {
            fs::remove_file(&retired)?;
        }
        fs::rename(exe, &retired)?;
        fs::rename(&staged, exe).inspect_err(|_| {
            let _ = fs::rename(&retired, exe);
        })
    };
    swap().map_err(|error| {
        let _ = fs::remove_file(&staged);
        failed(error)
    })
}

/// Delete the executable a previous update left behind.
pub fn remove_retired(exe: &Path) {
    let retired = sibling(exe, ".old");
    if retired.exists()
        && let Err(error) = fs::remove_file(&retired)
    {
        tracing::debug!("Could not remove {}: {error}", retired.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_uninstaller_marks_an_installed_copy() {
        let directory = tempfile::tempdir().unwrap();
        let exe = directory.path().join("app.exe");
        assert!(is_portable(&exe));
        fs::write(directory.path().join("uninstall.exe"), "").unwrap();
        assert!(!is_portable(&exe));
    }

    #[test]
    fn replacing_keeps_the_name_and_cleans_up() {
        let directory = tempfile::tempdir().unwrap();
        let exe = directory.path().join("app_0.2.7_x64-portable.exe");
        fs::write(&exe, "one").unwrap();
        // Twice, so a leftover from the first update is in the way.
        replace_executable(&exe, b"two").unwrap();
        replace_executable(&exe, b"three").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"three");
        remove_retired(&exe);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_failed_swap_leaves_the_app_in_place() {
        let directory = tempfile::tempdir().unwrap();
        let exe = directory.path().join("app.exe");
        fs::write(&exe, "one").unwrap();
        // A folder in the way cannot be removed as a file.
        fs::create_dir(directory.path().join("app.exe.old")).unwrap();
        assert!(replace_executable(&exe, b"two").is_err());
        assert_eq!(fs::read(&exe).unwrap(), b"one");
        assert!(!directory.path().join("app.exe.new").exists());
    }
}
