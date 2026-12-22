//! Sign-in-free presence backend: picks the status in the Teams desktop client
//! the user is already signed in to, through Windows UI Automation.
//!
//! This makes the same choice a person makes in the profile menu. It never
//! reads Teams' tokens, cookies, or network traffic, and never simulates
//! keyboard or mouse input, so it cannot type into the wrong window.

use std::sync::Mutex;

use crate::error::{AppError, Result};
use crate::graph::PresenceInfo;
use crate::teams_log;

/// Only one menu interaction may run at a time.
static UI_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TeamsStatus {
    Available,
    Busy,
    DoNotDisturb,
    BeRightBack,
    Away,
    /// "Reset status": hand presence back to Teams' own activity detection.
    Reset,
}

impl TeamsStatus {
    pub fn from_availability(availability: &str) -> Result<Self> {
        match availability {
            "Available" => Ok(Self::Available),
            "Busy" => Ok(Self::Busy),
            "DoNotDisturb" => Ok(Self::DoNotDisturb),
            "BeRightBack" => Ok(Self::BeRightBack),
            "Away" => Ok(Self::Away),
            other => Err(AppError::InvalidInput(format!(
                "The Teams app has no menu entry for '{other}'"
            ))),
        }
    }

    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    fn menu_labels(self) -> &'static [&'static str] {
        match self {
            Self::Available => &["available"],
            Self::Busy => &["busy"],
            Self::DoNotDisturb => &["do not disturb"],
            Self::BeRightBack => &["be right back"],
            Self::Away => &["appear away", "away"],
            Self::Reset => &["reset status"],
        }
    }
}

pub async fn set_status(status: TeamsStatus) -> Result<()> {
    run_blocking(move || platform::set_status(status)).await
}

/// Set or clear the Teams status message through the profile menu dialog.
/// `None` or an empty string clears the current message.
pub async fn set_status_message(message: Option<&str>, show_when_messaged: bool) -> Result<()> {
    let message = message
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| text.chars().take(280).collect::<String>());
    run_blocking(move || platform::set_status_message(message.as_deref(), show_when_messaged)).await
}

/// The current status, from Teams' log when possible. Safe to call often.
/// The flag is true when the answer came from the window itself.
pub async fn read_presence() -> Result<(PresenceInfo, bool)> {
    let logged = tauri::async_runtime::spawn_blocking(teams_log::read_presence)
        .await
        .map_err(|error| AppError::Internal(format!("Reading the Teams log failed: {error}")))?;
    match logged {
        Some(info) => Ok((info, false)),
        None => Ok((read_window_presence().await?, true)),
    }
}

/// Read the status shown on the Teams profile button. Opens no menu, but can
/// briefly un-minimize the window.
pub async fn read_window_presence() -> Result<PresenceInfo> {
    let name = run_blocking(platform::read_profile_name).await?;
    let (availability, activity) = status_from_name(&name).ok_or_else(|| {
        AppError::TeamsApp(
            "Teams is open, but its status could not be read. Teams must use English as its display language."
                .into(),
        )
    })?;
    Ok(PresenceInfo {
        id: None,
        availability: Some(availability.to_string()),
        activity: Some(activity.to_string()),
        status_message: None,
    })
}

async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = UI_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        work()
    })
    .await
    .map_err(|error| AppError::Internal(format!("Teams automation task failed: {error}")))?
}

fn normalize(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Whole-phrase search, so "unavailable" never counts as "available".
fn contains_phrase(text: &str, phrase: &str) -> bool {
    text.match_indices(phrase).any(|(start, _)| {
        let before = text[..start].chars().next_back();
        let after = text[start + phrase.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    })
}

/// Profile button names look like "Your profile, status Do not disturb".
/// Returns availability and activity; the activity differs from the availability
/// only when Teams itself detected what the user is doing (a call, a meeting…).
fn status_from_name(name: &str) -> Option<(&'static str, &'static str)> {
    let name = normalize(name);
    // Only look after "status" so a display name cannot be read as a presence.
    let status = name.rsplit_once("status").map_or("", |(_, rest)| rest);
    const PHRASES: [(&str, &str, &str); 13] = [
        ("do not disturb", "DoNotDisturb", "DoNotDisturb"),
        ("presenting", "DoNotDisturb", "Presenting"),
        ("focusing", "DoNotDisturb", "Focusing"),
        ("be right back", "BeRightBack", "BeRightBack"),
        ("in a call", "Busy", "InACall"),
        ("in a meeting", "Busy", "InAMeeting"),
        ("on the phone", "Busy", "InACall"),
        ("busy", "Busy", "Busy"),
        ("out of office", "Away", "Away"),
        ("away", "Away", "Away"),
        ("offline", "Offline", "Offline"),
        ("invisible", "Offline", "Offline"),
        ("available", "Available", "Available"),
    ];
    PHRASES
        .iter()
        .find(|(phrase, _, _)| contains_phrase(status, phrase))
        .map(|(_, availability, activity)| (*availability, *activity))
}

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
mod matching {
    use super::{TeamsStatus, contains_phrase, normalize};

    /// The profile-menu row that shows the current status and opens the list.
    pub fn is_current_status_row(name: &str) -> bool {
        const LABELS: [&str; 14] = [
            "available",
            "busy",
            "do not disturb",
            "be right back",
            "appear away",
            "away",
            "appear offline",
            "offline",
            "in a call",
            "in a meeting",
            "presenting",
            "focusing",
            "on the phone",
            "out of office",
        ];
        let name = normalize(name);
        !name.contains("message")
            && !name.contains("location")
            && LABELS.iter().any(|label| contains_phrase(&name, label))
    }

    /// A choice in the status list: the label, optionally followed by a
    /// punctuation-separated suffix such as ", selected".
    pub fn is_choice(name: &str, status: TeamsStatus) -> bool {
        let name = normalize(name);
        status.menu_labels().iter().any(|label| {
            name.strip_prefix(label)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with([',', '.', ';', '(']))
        })
    }

    /// The menu entry that opens the status-message editor.
    /// The menu item that opens the message editor. Teams labels it "Set"
    /// when no message exists and "Edit" when one does.
    pub fn is_status_message_entry(name: &str) -> bool {
        let name = normalize(name);
        name.starts_with("set status message") || name.starts_with("edit status message")
    }

    /// The entry present only when no message exists — a cleared state.
    pub fn is_set_message_entry(name: &str) -> bool {
        normalize(name).starts_with("set status message")
    }

    /// The menu's dedicated delete entry, present only when a message exists.
    pub fn is_message_delete_entry(name: &str) -> bool {
        normalize(name).starts_with("delete status message")
    }

    /// A confirmation button in the delete prompt, if Teams shows one.
    pub fn is_delete_confirm_button(name: &str) -> bool {
        let name = normalize(name);
        (name.starts_with("delete") && !name.contains("status message"))
            || name.starts_with("yes")
            || name.starts_with("remove")
    }

    /// Buttons that confirm the status-message editor.
    pub fn is_message_save_button(name: &str) -> bool {
        let name = normalize(name);
        ["done", "save", "apply"]
            .iter()
            .any(|label| name.strip_prefix(label).is_some_and(|rest| rest.is_empty()))
    }

    /// Whether the profile button agrees with the status just chosen. Calls and
    /// meetings legitimately outrank a chosen status, so those count as applied.
    pub fn confirms(name: &str, status: TeamsStatus) -> bool {
        let name = normalize(name);
        let shown = name.rsplit_once("status").map_or("", |(_, rest)| rest);
        let overridden = [
            "in a call",
            "in a meeting",
            "presenting",
            "focusing",
            "on the phone",
            "out of office",
        ];
        status == TeamsStatus::Reset
            || status
                .menu_labels()
                .iter()
                .chain(overridden.iter())
                .any(|label| contains_phrase(shown, label))
    }
}

#[cfg(not(windows))]
mod platform {
    use super::TeamsStatus;
    use crate::error::{AppError, Result};

    fn unsupported<T>() -> Result<T> {
        Err(AppError::TeamsApp(
            "Controlling the Teams app without sign-in is only available on Windows".into(),
        ))
    }

    pub fn set_status(_status: TeamsStatus) -> Result<()> {
        unsupported()
    }

    pub fn read_profile_name() -> Result<String> {
        unsupported()
    }

    pub fn set_status_message(_message: Option<&str>, _show_when_messaged: bool) -> Result<()> {
        unsupported()
    }
}

#[cfg(windows)]
mod platform {
    use std::time::{Duration, Instant};

    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Accessibility::*;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP,
        KEYEVENTF_UNICODE, SendInput, VIRTUAL_KEY, VK_A, VK_CONTROL, VK_DELETE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SW_SHOWMINNOACTIVE,
        SW_SHOWNOACTIVATE, ShowWindow,
    };
    use windows::core::{BOOL, BSTR, PWSTR};

    use super::{TeamsStatus, matching, normalize};
    use crate::error::{AppError, Result};

    const PROFILE_BUTTON_ID: &str = "idna-me-control-avatar-trigger";
    /// Chromium builds its accessibility tree lazily after the first query.
    const TREE_TIMEOUT: Duration = Duration::from_secs(10);
    const MENU_TIMEOUT: Duration = Duration::from_secs(5);
    const POLL: Duration = Duration::from_millis(200);

    impl From<windows::core::Error> for AppError {
        fn from(error: windows::core::Error) -> Self {
            AppError::TeamsApp(format!("Windows UI Automation failed: {error}"))
        }
    }

    struct ComGuard;
    impl ComGuard {
        fn new() -> Result<Self> {
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok()?;
            Ok(Self)
        }
    }
    impl Drop for ComGuard {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    /// Closes the profile menu on every exit path, including failures.
    struct OpenMenu<'a>(&'a IUIAutomationElement);
    impl Drop for OpenMenu<'_> {
        fn drop(&mut self) {
            if let Some(pattern) = expand_pattern(self.0)
                && unsafe { pattern.CurrentExpandCollapseState() }
                    .is_ok_and(|state| state == ExpandCollapseState_Expanded)
            {
                let _ = unsafe { pattern.Collapse() };
            }
        }
    }

    unsafe extern "system" fn collect_window(hwnd: HWND, data: LPARAM) -> BOOL {
        // SAFETY: `data` is the Vec passed by `teams_windows`, alive for the call.
        let windows = unsafe { &mut *(data.0 as *mut Vec<HWND>) };
        if unsafe { IsWindowVisible(hwnd) }.as_bool() && is_teams_window(hwnd) {
            windows.push(hwnd);
        }
        true.into()
    }

    fn teams_windows() -> Result<Vec<HWND>> {
        let mut windows: Vec<HWND> = Vec::new();
        unsafe { EnumWindows(Some(collect_window), LPARAM(&raw mut windows as isize)) }?;
        if windows.is_empty() {
            return Err(AppError::TeamsApp(
                "No Teams window found. Open Microsoft Teams and leave its window open or minimized (not closed to the tray)."
                    .into(),
            ));
        }
        Ok(windows)
    }

    fn is_teams_window(hwnd: HWND) -> bool {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) })
        else {
            return false;
        };
        let mut buffer = [0u16; 1024];
        let mut length = buffer.len() as u32;
        let result = unsafe {
            QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(buffer.as_mut_ptr()),
                &mut length,
            )
        };
        let _ = unsafe { CloseHandle(process) };
        result.is_ok()
            && String::from_utf16_lossy(&buffer[..length as usize])
                .rsplit('\\')
                .next()
                .is_some_and(|name| name.eq_ignore_ascii_case("ms-teams.exe"))
    }

    struct Session {
        automation: IUIAutomation,
        root: IUIAutomationElement,
        profile: IUIAutomationElement,
        /// Windows we un-minimized so Chromium would lay out its tree.
        /// Re-minimized when the session ends.
        restored: Vec<HWND>,
    }

    impl Drop for Session {
        fn drop(&mut self) {
            for &hwnd in &self.restored {
                let _ = unsafe { ShowWindow(hwnd, SW_SHOWMINNOACTIVE) };
            }
        }
    }

    impl Session {
        fn open() -> Result<Self> {
            let automation: IUIAutomation =
                unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }?;
            let condition = unsafe {
                automation.CreatePropertyCondition(
                    UIA_AutomationIdPropertyId,
                    &VARIANT::from(BSTR::from(PROFILE_BUTTON_ID)),
                )
            }?;
            let deadline = Instant::now() + TREE_TIMEOUT;
            // Chromium trims its accessibility tree while minimized, so after a
            // short grace period un-minimize Teams (without activating it). The
            // windows are minimized again when the session ends.
            let restore_after = Instant::now() + Duration::from_millis(1200);
            let mut restored: Vec<HWND> = Vec::new();
            loop {
                // Re-enumerate every pass: Teams can recreate its window.
                let windows = teams_windows()?;
                // Meeting and pop-out chat windows have no profile button.
                for &hwnd in &windows {
                    let Ok(root) = (unsafe { automation.ElementFromHandle(hwnd) }) else {
                        continue;
                    };
                    if let Ok(profile) =
                        unsafe { root.FindFirst(TreeScope_Descendants, &condition) }
                    {
                        return Ok(Self {
                            automation,
                            root,
                            profile,
                            restored,
                        });
                    }
                }
                if Instant::now() >= restore_after {
                    for &hwnd in &windows {
                        if unsafe { IsIconic(hwnd) }.as_bool() && !restored.contains(&hwnd) {
                            let _ = unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
                            restored.push(hwnd);
                        }
                    }
                }
                if Instant::now() >= deadline {
                    for &hwnd in &restored {
                        let _ = unsafe { ShowWindow(hwnd, SW_SHOWMINNOACTIVE) };
                    }
                    return Err(AppError::TeamsApp(
                        "Teams is running, but its profile button was not found. Open the main Teams window once, then leave it open or minimized (not closed to the tray)."
                            .into(),
                    ));
                }
                std::thread::sleep(POLL);
            }
        }

        /// Every interactive element in the Teams window with its name.
        fn controls(&self) -> Result<Vec<(IUIAutomationElement, String)>> {
            let types = [
                UIA_ButtonControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_ListItemControlTypeId,
            ];
            let mut condition: Option<IUIAutomationCondition> = None;
            for control_type in types {
                let next = unsafe {
                    self.automation.CreatePropertyCondition(
                        UIA_ControlTypePropertyId,
                        &VARIANT::from(control_type.0),
                    )
                }?;
                condition = Some(match condition {
                    Some(previous) => {
                        unsafe { self.automation.CreateOrCondition(&previous, &next) }?
                    }
                    None => next,
                });
            }
            let condition = condition.expect("at least one control type");
            let cache = unsafe { self.automation.CreateCacheRequest() }?;
            unsafe { cache.AddProperty(UIA_NamePropertyId) }?;
            let found = unsafe {
                self.root
                    .FindAllBuildCache(TreeScope_Descendants, &condition, &cache)
            }?;
            let mut controls = Vec::new();
            for index in 0..unsafe { found.Length() }? {
                let element = unsafe { found.GetElement(index) }?;
                let name = unsafe { element.CachedName() }
                    .map(|name| name.to_string())
                    .unwrap_or_default();
                if !name.trim().is_empty() {
                    controls.push((element, name));
                }
            }
            Ok(controls)
        }

        fn contains(
            &self,
            known: &[(IUIAutomationElement, String)],
            element: &IUIAutomationElement,
            name: &str,
        ) -> bool {
            known.iter().any(|(other, other_name)| {
                other_name == name
                    && unsafe { self.automation.CompareElements(other, element) }
                        .is_ok_and(|same| same.as_bool())
            })
        }

        /// Wait for an edit control that did not exist in `before` — the
        /// status-message editor is the only edit the menu ever adds.
        fn wait_for_new_edits(
            &self,
            before: &[(usize, Vec<IUIAutomationElement>)],
        ) -> Result<Vec<IUIAutomationElement>> {
            let deadline = Instant::now() + MENU_TIMEOUT;
            loop {
                let fresh = self.new_edits(before)?;
                if !fresh.is_empty() {
                    // Let the rest of the editor render, then collect again —
                    // the popup holds more than one edit control.
                    std::thread::sleep(Duration::from_millis(500));
                    let settled = self.new_edits(before)?;
                    return Ok(if settled.is_empty() { fresh } else { settled });
                }
                if Instant::now() >= deadline {
                    return Err(AppError::TeamsApp(
                        "The status message editor did not open — no text box appeared in any Teams window."
                            .into(),
                    ));
                }
                std::thread::sleep(POLL);
            }
        }

        /// Editable controls that were not in the `before` snapshot.
        fn new_edits(
            &self,
            before: &[(usize, Vec<IUIAutomationElement>)],
        ) -> Result<Vec<IUIAutomationElement>> {
            let mut fresh = Vec::new();
            for (hwnd_key, edits) in all_teams_edits(&self.automation)? {
                let baseline = before
                    .iter()
                    .find(|(key, _)| key == &hwnd_key)
                    .map(|(_, edits)| edits);
                for edit in edits {
                    let known = baseline.is_some_and(|baseline| {
                        baseline.iter().any(|old| {
                            unsafe { self.automation.CompareElements(old, &edit) }
                                .is_ok_and(|same| same.as_bool())
                        })
                    });
                    if !known {
                        fresh.push(edit);
                    }
                }
            }
            Ok(fresh)
        }

        /// Wait for a matching control that was NOT in `before`. Restricting the
        /// search to what a menu just added keeps chats, channels, or buttons
        /// that happen to be called "Busy" from ever being activated.
        fn wait_for_new(
            &self,
            before: &[(IUIAutomationElement, String)],
            step: &str,
            matches: impl Fn(&str) -> bool,
        ) -> Result<IUIAutomationElement> {
            let deadline = Instant::now() + MENU_TIMEOUT;
            loop {
                let controls = self.controls()?;
                let best = controls
                    .iter()
                    .filter(|(_, name)| matches(name))
                    .filter(|(element, name)| !self.contains(before, element, name))
                    // Rows that also carry the account name are longer.
                    .min_by_key(|(_, name)| name.len());
                if let Some((element, _)) = best {
                    return Ok(element.clone());
                }
                if Instant::now() >= deadline {
                    let seen: Vec<String> = controls
                        .iter()
                        .filter(|(element, name)| !self.contains(before, element, name))
                        .take(12)
                        .map(|(_, name)| format!("“{}”", name.chars().take(40).collect::<String>()))
                        .collect();
                    return Err(AppError::TeamsApp(format!(
                        "Could not find {step} in the Teams profile menu (Teams must be in English). Menu entries seen: {}",
                        if seen.is_empty() {
                            "none".to_string()
                        } else {
                            seen.join(", ")
                        }
                    )));
                }
                std::thread::sleep(POLL);
            }
        }
    }

    /// Editable controls in every Teams window, keyed by window handle. The
    /// status-message editor may live in the main window or a pop-out.
    fn all_teams_edits(
        automation: &IUIAutomation,
    ) -> Result<Vec<(usize, Vec<IUIAutomationElement>)>> {
        let condition = unsafe {
            automation.CreatePropertyCondition(
                UIA_ControlTypePropertyId,
                &VARIANT::from(UIA_EditControlTypeId.0),
            )
        }?;
        let mut result = Vec::new();
        for hwnd in teams_windows()? {
            let Ok(root) = (unsafe { automation.ElementFromHandle(hwnd) }) else {
                continue;
            };
            let Ok(found) = (unsafe { root.FindAll(TreeScope_Descendants, &condition) }) else {
                continue;
            };
            let mut edits = Vec::new();
            for index in 0..unsafe { found.Length() }? {
                if let Ok(edit) = unsafe { found.GetElement(index) } {
                    edits.push(edit);
                }
            }
            result.push((hwnd.0 as usize, edits));
        }
        Ok(result)
    }

    fn expand_pattern(
        element: &IUIAutomationElement,
    ) -> Option<IUIAutomationExpandCollapsePattern> {
        unsafe { element.GetCurrentPatternAs(UIA_ExpandCollapsePatternId) }.ok()
    }

    /// Activate a control through whichever accessibility pattern it offers.
    /// Chromium exposes exactly one of these depending on the ARIA role.
    fn activate(element: &IUIAutomationElement) -> Result<()> {
        unsafe {
            if let Some(pattern) = expand_pattern(element)
                && pattern
                    .CurrentExpandCollapseState()
                    .is_ok_and(|state| state == ExpandCollapseState_Collapsed)
            {
                return Ok(pattern.Expand()?);
            }
            if let Ok(pattern) =
                element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            {
                return Ok(pattern.Invoke()?);
            }
            if let Ok(pattern) = element
                .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                    UIA_LegacyIAccessiblePatternId,
                )
            {
                return Ok(pattern.DoDefaultAction()?);
            }
            let pattern: IUIAutomationSelectionItemPattern =
                element.GetCurrentPatternAs(UIA_SelectionItemPatternId)?;
            Ok(pattern.Select()?)
        }
    }

    pub fn read_profile_name() -> Result<String> {
        let _com = ComGuard::new()?;
        let session = Session::open()?;
        Ok(unsafe { session.profile.CurrentName() }?.to_string())
    }

    /// Write text into an edit control through accessibility patterns.
    /// Chromium implements ValuePattern by dispatching real input events.
    /// Read back what the edit control currently holds, if anything.
    fn edit_value(edit: &IUIAutomationElement) -> Option<String> {
        unsafe {
            if let Ok(pattern) =
                edit.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                if let Ok(value) = pattern.CurrentValue() {
                    return Some(value.to_string());
                }
            }
            if let Ok(pattern) = edit.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                UIA_LegacyIAccessiblePatternId,
            ) {
                if let Ok(value) = pattern.CurrentValue() {
                    return Some(value.to_string());
                }
            }
        }
        None
    }

    /// Short human description of an edit control for diagnostics.
    fn describe_edit(edit: &IUIAutomationElement) -> String {
        unsafe {
            let name = edit
                .CurrentName()
                .map(|text| text.to_string())
                .unwrap_or_default();
            let id = edit
                .CurrentAutomationId()
                .map(|text| text.to_string())
                .unwrap_or_default();
            let clip = |text: &str| text.chars().take(40).collect::<String>();
            format!("name='{}' id='{}'", clip(&name), clip(&id))
        }
    }

    /// Whether the control reports itself read-only through ValuePattern.
    fn edit_read_only(edit: &IUIAutomationElement) -> Option<bool> {
        unsafe {
            edit.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .ok()
                .and_then(|pattern| pattern.CurrentIsReadOnly().ok())
                .map(|flag| flag.as_bool())
        }
    }

    /// A key event carrying a Unicode code unit, for characters.
    fn unicode_event(unit: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: unit,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    /// A virtual-key event, for Ctrl, Delete and the like.
    fn key_event(vk: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    /// Replace the focused editable content with `text`: select all, then
    /// type the replacement (or press Delete when clearing). Every character
    /// goes through SendInput as a real key event — the only mechanism React
    /// consistently acknowledges. Batching keeps user input from
    /// interleaving mid-message.
    fn type_replacement(text: &str) -> Result<()> {
        let up = KEYEVENTF_KEYUP;
        let mut events = vec![
            key_event(VK_CONTROL, KEYBD_EVENT_FLAGS(0)),
            key_event(VK_A, KEYBD_EVENT_FLAGS(0)),
            key_event(VK_A, up),
            key_event(VK_CONTROL, up),
        ];
        if text.is_empty() {
            events.push(key_event(VK_DELETE, KEYBD_EVENT_FLAGS(0)));
            events.push(key_event(VK_DELETE, up));
        } else {
            let mut buffer = [0u16; 2];
            for character in text.chars() {
                for unit in character.encode_utf16(&mut buffer) {
                    events.push(unicode_event(*unit, KEYEVENTF_UNICODE));
                    events.push(unicode_event(*unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                }
            }
        }
        let sent = unsafe { SendInput(&events, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize != events.len() {
            return Err(AppError::TeamsApp(
                "Windows did not accept the simulated keystrokes.".into(),
            ));
        }
        Ok(())
    }

    /// Whether keyboard focus is on this edit control or at least some edit.
    fn focus_is_editable(automation: &IUIAutomation, edit: &IUIAutomationElement) -> bool {
        unsafe {
            let Ok(focused) = automation.GetFocusedElement() else {
                return false;
            };
            if automation
                .CompareElements(edit, &focused)
                .is_ok_and(|same| same.as_bool())
            {
                return true;
            }
            focused
                .CurrentControlType()
                .is_ok_and(|kind| kind == UIA_EditControlTypeId)
        }
    }

    /// Clear the message through the menu's dedicated delete entry. When no
    /// message exists there is nothing to do — clearing is idempotent.
    fn clear_status_message(
        session: &Session,
        closed: &[(IUIAutomationElement, String)],
        menu: OpenMenu<'_>,
    ) -> Result<()> {
        let _ = closed;
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut delete = None;
        let mut already_clear = false;
        while Instant::now() < deadline && delete.is_none() && !already_clear {
            let controls = session.controls()?;
            if let Some((entry, _)) = controls
                .iter()
                .find(|(_, name)| matching::is_message_delete_entry(name))
            {
                delete = Some(entry.clone());
            } else if controls
                .iter()
                .any(|(_, name)| matching::is_set_message_entry(name))
            {
                already_clear = true;
            } else {
                std::thread::sleep(POLL);
            }
        }
        if already_clear {
            return Ok(());
        }
        let Some(entry) = delete else {
            return Err(AppError::TeamsApp(
                "Teams shows neither a delete nor a set status message entry.".into(),
            ));
        };
        activate(&entry)?;

        // Teams may ask for confirmation before deleting.
        let confirm_deadline = Instant::now() + Duration::from_millis(1800);
        while Instant::now() < confirm_deadline {
            if let Some((button, _)) = session
                .controls()?
                .iter()
                .find(|(_, name)| matching::is_delete_confirm_button(name))
            {
                let _ = activate(button);
                break;
            }
            std::thread::sleep(POLL);
        }

        // Verify by reopening the menu: the plain "Set status message" entry
        // must be back and the delete entry gone.
        drop(menu);
        std::thread::sleep(POLL);
        let reopened = OpenMenu(&session.profile);
        activate(&session.profile)?;
        let verify_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < verify_deadline {
            let controls = session.controls()?;
            let back = controls
                .iter()
                .any(|(_, name)| matching::is_set_message_entry(name));
            let gone = !controls
                .iter()
                .any(|(_, name)| matching::is_message_delete_entry(name));
            if back && gone {
                drop(reopened);
                return Ok(());
            }
            std::thread::sleep(POLL);
        }
        Err(AppError::TeamsApp(
            "The status message still exists after deletion.".into(),
        ))
    }

    /// Checkbox controls in the main window that were not in the snapshot.
    fn new_checkboxes(
        session: &Session,
        before: &[(IUIAutomationElement, String)],
    ) -> Result<Vec<(IUIAutomationElement, String)>> {
        let condition = unsafe {
            session.automation.CreatePropertyCondition(
                UIA_ControlTypePropertyId,
                &VARIANT::from(UIA_CheckBoxControlTypeId.0),
            )
        }?;
        let found = unsafe { session.root.FindAll(TreeScope_Descendants, &condition) }?;
        let mut boxes = Vec::new();
        for index in 0..unsafe { found.Length() }? {
            let element = unsafe { found.GetElement(index) }?;
            let known = before.iter().any(|(old, _)| {
                unsafe { session.automation.CompareElements(old, &element) }
                    .is_ok_and(|same| same.as_bool())
            });
            if !known {
                let name = unsafe { element.CurrentName() }
                    .map(|text| text.to_string())
                    .unwrap_or_default();
                boxes.push((element, name));
            }
        }
        Ok(boxes)
    }

    /// Tick the editor's "show when people message me" checkbox. Teams
    /// remembers its state, so an already-checked box is left alone.
    fn ensure_show_when_messaged(
        session: &Session,
        before: &[(IUIAutomationElement, String)],
    ) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(3);
        let boxes = loop {
            let boxes = new_checkboxes(session, before)?;
            if !boxes.is_empty() || Instant::now() >= deadline {
                break boxes;
            }
            std::thread::sleep(POLL);
        };
        if boxes.is_empty() {
            return Err(AppError::TeamsApp(
                "The status message editor shows no visibility checkbox.".into(),
            ));
        }
        // Prefer the exact label; fall back to the only checkbox present.
        let (checkbox, label) = boxes
            .iter()
            .find(|(_, name)| normalize(name).contains("show when people message me"))
            .or(if boxes.len() == 1 {
                boxes.first()
            } else {
                None
            })
            .ok_or_else(|| {
                AppError::TeamsApp(format!(
                    "Could not identify the visibility checkbox among: {}",
                    boxes
                        .iter()
                        .map(|(_, name)| format!("'{name}'"))
                        .collect::<Vec<_>>()
                        .join(", ")
                ))
            })?;
        let _ = label;
        let toggle: IUIAutomationTogglePattern = unsafe {
            checkbox
                .GetCurrentPatternAs(UIA_TogglePatternId)
                .map_err(|_| {
                    AppError::TeamsApp(
                        "The visibility checkbox does not expose a toggle control.".into(),
                    )
                })?
        };
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let state = unsafe { toggle.CurrentToggleState() }.unwrap_or(ToggleState_Off);
            if state == ToggleState_On {
                return Ok(());
            }
            let _ = unsafe { toggle.Toggle() };
            std::thread::sleep(Duration::from_millis(250));
            if Instant::now() >= deadline {
                return Err(AppError::TeamsApp(
                    "The visibility checkbox could not be switched on.".into(),
                ));
            }
        }
    }

    /// The editor popup can hold several edit controls — decoys like the
    /// duration dropdown's field must not receive the text. Focus each
    /// candidate in turn and type only when focus verifiably lands in an
    /// editable control; keystrokes can never leak into another window.
    fn write_message_text(
        automation: &IUIAutomation,
        edits: &[IUIAutomationElement],
        text: &str,
    ) -> Result<()> {
        let mut notes = Vec::new();
        for edit in edits {
            let description = describe_edit(edit);
            if edit_read_only(edit) == Some(true) {
                notes.push(format!("({description}) read-only, skipped"));
                continue;
            }
            if unsafe { edit.SetFocus() }.is_err() {
                notes.push(format!("({description}) could not be focused"));
                continue;
            }
            std::thread::sleep(Duration::from_millis(200));
            if !focus_is_editable(automation, edit) {
                notes.push(format!("({description}) focus did not land in it"));
                continue;
            }
            if let Err(error) = type_replacement(text) {
                notes.push(format!("({description}) {error}"));
                continue;
            }
            // Real input events make React commit the text; the readback
            // should now reflect it.
            std::thread::sleep(Duration::from_millis(350));
            match edit_value(edit) {
                Some(current) if current == text => return Ok(()),
                _ if text.is_empty() => return Ok(()),
                Some(current) => {
                    notes.push(format!(
                        "({description}) typed, but the box still shows '{}'",
                        current.chars().take(30).collect::<String>()
                    ));
                }
                None => {
                    notes.push(format!(
                        "({description}) typed, but the value is unreadable"
                    ));
                }
            }
        }
        Err(AppError::TeamsApp(format!(
            "The Teams status message box did not accept the text. Edit controls tried: {}",
            if notes.is_empty() {
                "none found".to_string()
            } else {
                notes.join(" | ")
            }
        )))
    }

    pub fn set_status_message(message: Option<&str>, show_when_messaged: bool) -> Result<()> {
        let _com = ComGuard::new()?;
        let session = Session::open()?;
        // If the user already has the menu open, start from a closed one.
        drop(OpenMenu(&session.profile));
        std::thread::sleep(POLL);

        let closed = session.controls()?;
        let closed_edits = all_teams_edits(&session.automation)?;
        let menu = OpenMenu(&session.profile);
        activate(&session.profile)?;
        if message.is_none() {
            return clear_status_message(&session, &closed, menu);
        }

        let entry = session.wait_for_new(&closed, "the status message entry", |name| {
            matching::is_status_message_entry(name)
        })?;
        activate(&entry)?;

        let edits = session.wait_for_new_edits(&closed_edits)?;
        // Let the editor finish hydrating before writing into it.
        std::thread::sleep(Duration::from_millis(400));
        write_message_text(&session.automation, &edits, message.unwrap_or(""))?;
        let edit = edits.first().cloned();

        if show_when_messaged {
            ensure_show_when_messaged(&session, &closed)?;
        }

        // The editor's confirm button is new since before the menu opened.
        let save = session.wait_for_new(&closed, "the editor's Done button", |name| {
            matching::is_message_save_button(name)
        })?;
        activate(&save)?;

        // Confirm the editor actually closed; a disabled save button would
        // leave it open with the message unapplied.
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            std::thread::sleep(POLL);
            let gone = match &edit {
                Some(edit) => unsafe { edit.CurrentName() }.is_err(),
                None => session.new_edits(&closed_edits)?.is_empty(),
            };
            if gone {
                drop(menu);
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(AppError::TeamsApp(
                    "The status message editor stayed open — the message may not have been applied."
                        .into(),
                ));
            }
        }
    }

    pub fn set_status(status: TeamsStatus) -> Result<()> {
        let _com = ComGuard::new()?;
        let session = Session::open()?;
        // If the user already has the menu open, start from a closed one.
        drop(OpenMenu(&session.profile));
        std::thread::sleep(POLL);

        let closed = session.controls()?;
        let menu = OpenMenu(&session.profile);
        activate(&session.profile)?;
        let current = session.wait_for_new(&closed, "the current status", |name| {
            matching::is_current_status_row(name)
        })?;

        let opened = session.controls()?;
        activate(&current)?;
        let choice = session.wait_for_new(
            &opened,
            &format!("“{}”", status.menu_labels()[0]),
            |name| matching::is_choice(name, status),
        )?;
        activate(&choice)?;

        let deadline = Instant::now() + MENU_TIMEOUT;
        loop {
            std::thread::sleep(POLL);
            let name = unsafe { session.profile.CurrentName() }
                .map(|name| name.to_string())
                .unwrap_or_default();
            if matching::confirms(&name, status) {
                drop(menu);
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(AppError::TeamsApp(format!(
                    "The status was chosen, but Teams still shows “{name}”"
                )));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::matching::{confirms, is_choice, is_current_status_row};
    use super::*;

    #[test]
    fn calls_are_told_apart_from_a_chosen_busy_status() {
        let read = |name| status_from_name(name).unwrap();
        assert_eq!(read("Your profile, status Busy"), ("Busy", "Busy"));
        assert_eq!(read("Your profile, status In a call"), ("Busy", "InACall"));
        assert_eq!(
            read("Your profile, status Presenting"),
            ("DoNotDisturb", "Presenting")
        );
    }

    #[test]
    fn reads_status_from_profile_button() {
        let read = |name| status_from_name(name).map(|(availability, _)| availability);
        assert_eq!(read("Your profile, status Available"), Some("Available"));
        assert_eq!(
            read("Your profile, status Do not disturb"),
            Some("DoNotDisturb")
        );
        assert_eq!(read("Your profile, status In a call"), Some("Busy"));
        assert_eq!(read("Your profile, status Unavailable"), None);
        assert_eq!(read("Busy Person"), None);
    }

    #[test]
    fn choices_require_the_exact_label() {
        assert!(is_choice("Busy", TeamsStatus::Busy));
        assert!(is_choice("Appear away", TeamsStatus::Away));
        assert!(is_choice("Available, selected", TeamsStatus::Available));
        assert!(is_choice("Reset status", TeamsStatus::Reset));
        assert!(!is_choice("Busy Bees team", TeamsStatus::Busy));
        assert!(!is_choice("Available rooms", TeamsStatus::Available));
    }

    #[test]
    fn current_status_row_is_not_the_status_message_row() {
        assert!(is_current_status_row("Available"));
        assert!(is_current_status_row("Status: Do not disturb"));
        assert!(!is_current_status_row("Set status message"));
        assert!(!is_current_status_row("Sign out"));
    }

    #[test]
    fn be_right_back_maps_and_matches() {
        assert_eq!(
            TeamsStatus::from_availability("BeRightBack").unwrap(),
            TeamsStatus::BeRightBack
        );
        assert!(is_choice("Be right back", TeamsStatus::BeRightBack));
        assert!(confirms(
            "Your profile, status Be right back",
            TeamsStatus::BeRightBack
        ));
        // "be right back" must not be accepted as plain Away or Available.
        assert!(!is_choice("Be right back", TeamsStatus::Away));
    }

    #[test]
    fn status_message_entry_and_save_buttons() {
        use super::matching::{is_message_save_button, is_status_message_entry};
        assert!(is_status_message_entry("Set status message"));
        assert!(is_status_message_entry("Edit status message"));
        assert!(!is_status_message_entry("Available"));
        assert!(is_message_save_button("Done"));
        assert!(is_message_save_button("Save"));
        // The "Clear status message after" dropdown is not a save button.
        assert!(!is_message_save_button("Clear status message after"));
    }

    #[test]
    fn confirmation_accepts_calls_but_not_a_different_status() {
        let busy = TeamsStatus::Busy;
        assert!(confirms("Your profile, status Busy", busy));
        assert!(confirms("Your profile, status In a call", busy));
        assert!(!confirms("Your profile, status Available", busy));
    }
}
