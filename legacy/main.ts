import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";

type Nullable<T> = T | null;

interface FixedRule {
  id: string;
  enabled: boolean;
  name: string;
  days: string[];
  date: Nullable<string>;
  startTime: string;
  durationMinutes: number;
  availability: string;
  activity: string;
  statusMessage: Nullable<string>;
  priority: number;
}

interface PrayerAutomation {
  prayer: string;
  enabled: boolean;
  offsetMinutes: number;
  durationMinutes: number;
  availability: string;
  activity: string;
  statusMessage: Nullable<string>;
  priority: number;
}

interface PrayerSettings {
  enabled: boolean;
  latitude: number;
  longitude: number;
  timeZone: string;
  method: string;
  fajrAngle: number;
  ishaAngle: number;
  ishaIntervalMinutes: number;
  maghribOffsetMinutes: number;
  asrShadowFactor: number;
  highLatitudeRule: string;
  dhuhrAdjustmentMinutes: number;
  prayers: PrayerAutomation[];
}

interface AppSettings {
  schemaVersion: number;
  clientId: Nullable<string>;
  tenantId: string;
  schedulerEnabled: boolean;
  timeZone: string;
  refreshSeconds: number;
  outsideScheduleAction: string;
  outsideAvailability: string;
  outsideActivity: string;
  fixedRules: FixedRule[];
  prayer: PrayerSettings;
}

interface AuthState {
  signedIn: boolean;
  userLabel: Nullable<string>;
  expiresAt: Nullable<string>;
  scope: Nullable<string>;
  clientId: string;
  tenantId: string;
  usesBuiltinClient: boolean;
  pendingDeviceLogin: boolean;
}

interface DeviceLoginInfo {
  id: string;
  userCode: string;
  verificationUri: string;
  expiresAt: string;
  intervalSeconds: number;
  message: Nullable<string>;
}

interface PresenceInfo {
  id?: Nullable<string>;
  availability?: Nullable<string>;
  activity?: Nullable<string>;
  statusMessage?: Nullable<{
    message?: Nullable<{ content?: Nullable<string>; contentType?: Nullable<string> }>;
    expiryDateTime?: Nullable<{ dateTime?: Nullable<string>; timeZone?: Nullable<string> }>;
    publishedDateTime?: Nullable<string>;
  }>;
}

interface GraphUser {
  id?: Nullable<string>;
  displayName?: Nullable<string>;
  userPrincipalName?: Nullable<string>;
  mail?: Nullable<string>;
}

interface WindowInfo {
  key: string;
  label: string;
  kind: string;
  start: string;
  end: string;
  availability: string;
  activity: string;
  statusMessage: Nullable<string>;
  priority: number;
}

interface SchedulerSnapshot {
  enabled: boolean;
  running: boolean;
  lastTickAt: Nullable<string>;
  activeLabel: Nullable<string>;
  activeUntil: Nullable<string>;
  activeAvailability: Nullable<string>;
  activeActivity: Nullable<string>;
  lastWriteAt: Nullable<string>;
  lastError: Nullable<string>;
  lastErrorAt: Nullable<string>;
  totalWrites: number;
  lastEvent: Nullable<string>;
  manualOverrideUntil: Nullable<string>;
  nextWindows: WindowInfo[];
}

interface PrayerTimeInfo {
  prayer: string;
  displayName: string;
  time: string;
  localTime: string;
  enabled: boolean;
  offsetMinutes: number;
  durationMinutes: number;
}

interface Dashboard {
  auth: AuthState;
  scheduler: SchedulerSnapshot;
  presence: Nullable<PresenceInfo>;
  profile: Nullable<GraphUser>;
  presenceError: Nullable<string>;
  prayerTimesToday: PrayerTimeInfo[];
  prayerError: Nullable<string>;
}

interface DeviceLoginFinished {
  success: boolean;
  error: Nullable<string>;
}

const PRESENCE_OPTIONS = [
  { label: "Available", availability: "Available", activity: "Available" },
  { label: "Busy", availability: "Busy", activity: "InACall" },
  { label: "Busy — conference call", availability: "Busy", activity: "InAConferenceCall" },
  { label: "Away", availability: "Away", activity: "Away" },
  { label: "Do not disturb", availability: "DoNotDisturb", activity: "Presenting" },
];

const METHOD_PRESETS: Record<string, { fajr: number; isha: number; ishaInterval: number }> = {
  egypt: { fajr: 19.5, isha: 17.5, ishaInterval: 0 },
  mwl: { fajr: 18, isha: 17, ishaInterval: 0 },
  isna: { fajr: 15, isha: 15, ishaInterval: 0 },
  makkah: { fajr: 18.5, isha: 17.5, ishaInterval: 90 },
  karachi: { fajr: 18, isha: 18, ishaInterval: 0 },
};

const DAY_LABELS: Record<string, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

let settings: Nullable<AppSettings> = null;
let dashboard: Nullable<Dashboard> = null;
let deviceLogin: Nullable<DeviceLoginInfo> = null;
let previewTimes: Nullable<PrayerTimeInfo[]> = null;
let dirty = false;
let useBuiltinClient = true;
let toastTimer: number | undefined;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Missing element #${id}`);
  }
  return found as T;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function presenceIndex(availability: string, activity: string): number {
  const index = PRESENCE_OPTIONS.findIndex(
    (option) => option.availability === availability && option.activity === activity,
  );
  return index >= 0 ? index : 0;
}

function presencePair(select: HTMLSelectElement): { availability: string; activity: string } {
  const option = PRESENCE_OPTIONS[Number(select.value)] ?? PRESENCE_OPTIONS[0];
  return { availability: option.availability, activity: option.activity };
}

function presenceLabel(availability?: Nullable<string>, activity?: Nullable<string>): string {
  if (!availability) return "Unknown";
  const exact = PRESENCE_OPTIONS.find(
    (option) => option.availability === availability && option.activity === activity,
  );
  if (exact) return exact.label;
  if (availability === "DoNotDisturb") return "Do not disturb";
  return activity && activity !== availability ? `${availability} / ${activity}` : availability;
}

function presenceOptionsHtml(availability: string, activity: string): string {
  const selected = presenceIndex(availability, activity);
  return PRESENCE_OPTIONS.map(
    (option, index) =>
      `<option value="${index}" ${index === selected ? "selected" : ""}>${escapeHtml(option.label)}</option>`,
  ).join("");
}

function populatePresenceSelects(): void {
  document.querySelectorAll<HTMLSelectElement>("select.presence-select").forEach((select) => {
    const current = select.value;
    select.innerHTML = PRESENCE_OPTIONS.map(
      (option, index) => `<option value="${index}">${escapeHtml(option.label)}</option>`,
    ).join("");
    if (current) select.value = current;
  });
}

function formatDateTime(value?: Nullable<string>): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Invalid date";
  return date.toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTimeRange(start: string, end: string): string {
  const startDate = new Date(start);
  const endDate = new Date(end);
  const day = startDate.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  const startTime = startDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const endTime = endDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `${day}, ${startTime} → ${endTime}`;
}

function toast(message: string, kind: "success" | "error" | "neutral" = "neutral"): void {
  const toastElement = element("toast");
  toastElement.textContent = message;
  toastElement.className = `toast ${kind}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastElement.classList.add("hidden"), 4200);
}

function markDirty(): void {
  dirty = true;
  renderDirty();
}

function renderDirty(): void {
  element("dirty-pill").classList.toggle("hidden", !dirty);
}

function renderAuth(): void {
  const auth = dashboard?.auth;
  const pill = element("auth-pill");
  const detail = element("auth-detail");
  const signInButton = element<HTMLButtonElement>("sign-in");
  const signOutButton = element<HTMLButtonElement>("sign-out");

  if (!auth) {
    pill.textContent = "Checking…";
    pill.className = "pill neutral";
    detail.textContent = "";
    return;
  }

  if (auth.pendingDeviceLogin) {
    pill.textContent = "Waiting for sign-in";
    pill.className = "pill warning";
  } else if (auth.signedIn) {
    pill.textContent = "Connected";
    pill.className = "pill success";
  } else {
    pill.textContent = "Not connected";
    pill.className = "pill neutral";
  }

  const profileName = dashboard?.profile?.displayName || dashboard?.profile?.userPrincipalName;
  const user = profileName || auth.userLabel || "Microsoft account";
  const expiry = auth.expiresAt ? ` Token expires ${formatDateTime(auth.expiresAt)}.` : "";
  const appKind = auth.usesBuiltinClient ? "ms-teams-cli public app" : "custom app registration";
  detail.textContent = auth.signedIn
    ? `Signed in as ${user} using ${appKind}.${expiry}`
    : `Sign in with ${appKind}. Requested permissions are limited to User.Read, Presence.Read, Presence.ReadWrite, and offline_access.`;

  signInButton.disabled = auth.pendingDeviceLogin;
  signOutButton.disabled = !auth.signedIn;
}

function renderPresence(): void {
  const presence = dashboard?.presence;
  const availability = presence?.availability ?? "Not loaded";
  const activity = presence?.activity ?? "—";
  element("presence-availability").textContent = availability;
  element("presence-activity").textContent = presenceLabel(availability, activity);

  const dot = element("presence-dot");
  const normalized = (availability || "").toLowerCase();
  let dotClass = "unknown";
  if (normalized.includes("available")) dotClass = "available";
  else if (normalized.includes("donotdisturb")) dotClass = "dnd";
  else if (normalized.includes("busy")) dotClass = "busy";
  else if (normalized.includes("away") || normalized.includes("offline")) dotClass = "away";
  dot.className = `presence-dot ${dotClass}`;

  const message = presence?.statusMessage?.message?.content;
  const messageElement = element("presence-message");
  messageElement.classList.toggle("hidden", !message);
  messageElement.textContent = message ? `“${message}”` : "";

  const error = dashboard?.presenceError;
  const errorElement = element("presence-error");
  errorElement.classList.toggle("hidden", !error);
  errorElement.textContent = error ?? "";
}

function renderScheduler(): void {
  const scheduler = dashboard?.scheduler;
  const pill = element("scheduler-pill");
  if (!scheduler) return;

  if (scheduler.lastError) {
    pill.textContent = "Scheduler error";
    pill.className = "pill error";
  } else if (!scheduler.enabled) {
    pill.textContent = "Scheduler off";
    pill.className = "pill neutral";
  } else if (scheduler.activeLabel) {
    pill.textContent = `Active: ${scheduler.activeLabel}`;
    pill.className = "pill success";
  } else {
    pill.textContent = "Scheduler on";
    pill.className = "pill success";
  }

  element("active-rule").textContent = scheduler.activeLabel
    ? `${scheduler.activeLabel} until ${formatDateTime(scheduler.activeUntil)}`
    : "None";
  element("last-write").textContent = formatDateTime(scheduler.lastWriteAt);
  element("total-writes").textContent = String(scheduler.totalWrites);
  element("last-event").textContent = scheduler.lastEvent ?? "—";

  const errorElement = element("scheduler-error");
  errorElement.classList.toggle("hidden", !scheduler.lastError);
  errorElement.textContent = scheduler.lastError ?? "";

  renderUpcoming();
}

function renderUpcoming(): void {
  const list = element("upcoming-list");
  const windows = dashboard?.scheduler.nextWindows ?? [];
  if (windows.length === 0) {
    list.className = "upcoming-list empty-state";
    list.textContent = "No upcoming windows. Enable the scheduler, add a fixed rule, or enable prayer automation.";
    return;
  }
  list.className = "upcoming-list";
  list.innerHTML = windows
    .map(
      (windowInfo) => `<article class="upcoming-item">
        <div>
          <div class="upcoming-title">${escapeHtml(windowInfo.label)}</div>
          <div class="upcoming-meta">
            ${escapeHtml(formatTimeRange(windowInfo.start, windowInfo.end))} ·
            ${escapeHtml(presenceLabel(windowInfo.availability, windowInfo.activity))} ·
            ${windowInfo.kind === "prayer" ? "Prayer" : windowInfo.kind === "fixed" ? "Fixed rule" : "Fallback"}
          </div>
        </div>
        <span class="pill ${windowInfo.kind === "prayer" ? "warning" : "neutral"}">${escapeHtml(windowInfo.kind)}</span>
      </article>`,
    )
    .join("");
}

function renderSettingsInputs(): void {
  if (!settings) return;
  useBuiltinClient = !settings.clientId;
  element<HTMLInputElement>("use-builtin-client").checked = useBuiltinClient;
  const clientIdInput = element<HTMLInputElement>("client-id");
  clientIdInput.value = settings.clientId ?? "";
  clientIdInput.disabled = useBuiltinClient;
  element<HTMLInputElement>("tenant-id").value = settings.tenantId;

  element<HTMLInputElement>("scheduler-enabled").checked = settings.schedulerEnabled;
  element<HTMLInputElement>("schedule-timezone").value = settings.timeZone;
  element<HTMLInputElement>("refresh-seconds").value = String(settings.refreshSeconds);
  element<HTMLSelectElement>("outside-action").value = settings.outsideScheduleAction;
  element<HTMLSelectElement>("outside-presence").value = String(
    presenceIndex(settings.outsideAvailability, settings.outsideActivity),
  );
  renderOutsideVisibility();

  element<HTMLInputElement>("prayer-enabled").checked = settings.prayer.enabled;
  element<HTMLInputElement>("latitude").value = String(settings.prayer.latitude);
  element<HTMLInputElement>("longitude").value = String(settings.prayer.longitude);
  element<HTMLInputElement>("prayer-timezone").value = settings.prayer.timeZone;
  element<HTMLSelectElement>("method-preset").value = settings.prayer.method;
  element<HTMLInputElement>("fajr-angle").value = String(settings.prayer.fajrAngle);
  element<HTMLInputElement>("isha-angle").value = String(settings.prayer.ishaAngle);
  element<HTMLInputElement>("isha-interval").value = String(settings.prayer.ishaIntervalMinutes);
  element<HTMLInputElement>("maghrib-offset").value = String(settings.prayer.maghribOffsetMinutes);
  element<HTMLSelectElement>("asr-factor").value = String(settings.prayer.asrShadowFactor);
  element<HTMLInputElement>("dhuhr-adjustment").value = String(settings.prayer.dhuhrAdjustmentMinutes);
  element<HTMLSelectElement>("high-latitude-rule").value = settings.prayer.highLatitudeRule;

  renderFixedRules();
  renderPrayerTable();
}

function renderOutsideVisibility(): void {
  const action = element<HTMLSelectElement>("outside-action").value;
  element("outside-presence-row").classList.toggle("hidden", action !== "set");
}

function renderFixedRules(): void {
  if (!settings) return;
  const list = element("rules-list");
  if (settings.fixedRules.length === 0) {
    list.className = "rules-list empty-state";
    list.textContent = "No rules yet. Add one with the form.";
    return;
  }
  list.className = "rules-list";
  list.innerHTML = settings.fixedRules
    .map((rule) => {
      const days = rule.days.map((day) => DAY_LABELS[day] ?? day).join(", ");
      const when = rule.date ? `One-time on ${rule.date}` : days;
      return `<article class="rule-item ${rule.enabled ? "" : "disabled"}">
        <div>
          <div class="rule-name">${escapeHtml(rule.name)}</div>
          <div class="rule-meta">
            ${escapeHtml(when)} · ${escapeHtml(rule.startTime)} for ${rule.durationMinutes}m ·
            ${escapeHtml(presenceLabel(rule.availability, rule.activity))} · priority ${rule.priority}
          </div>
        </div>
        <div class="rule-actions">
          <button type="button" data-action="toggle" data-id="${escapeHtml(rule.id)}">${rule.enabled ? "Disable" : "Enable"}</button>
          <button type="button" data-action="edit" data-id="${escapeHtml(rule.id)}">Edit</button>
          <button type="button" data-action="delete" data-id="${escapeHtml(rule.id)}">Delete</button>
        </div>
      </article>`;
    })
    .join("");
}

function renderPrayerTable(): void {
  if (!settings) return;
  const body = element("prayer-table-body");
  if (document.activeElement instanceof HTMLElement && body.contains(document.activeElement)) {
    return;
  }
  const times = new Map((previewTimes ?? dashboard?.prayerTimesToday ?? []).map((item) => [item.prayer, item]));
  body.innerHTML = settings.prayer.prayers
    .map((automation) => {
      const time = times.get(automation.prayer);
      const displayName = time?.displayName ?? titleCase(automation.prayer);
      const message = automation.statusMessage ?? "";
      return `<tr data-prayer="${escapeHtml(automation.prayer)}">
        <td><span class="prayer-name">${escapeHtml(displayName)}</span></td>
        <td><span class="prayer-time">${escapeHtml(time?.localTime ?? "—")}</span></td>
        <td><input data-field="enabled" type="checkbox" ${automation.enabled ? "checked" : ""} /></td>
        <td><input data-field="offsetMinutes" type="number" min="-180" max="180" value="${automation.offsetMinutes}" title="minutes" /></td>
        <td><input data-field="durationMinutes" type="number" min="5" max="240" value="${automation.durationMinutes}" title="minutes" /></td>
        <td><select data-field="presence">${presenceOptionsHtml(automation.availability, automation.activity)}</select></td>
        <td><input data-field="statusMessage" type="text" maxlength="280" value="${escapeHtml(message)}" placeholder="Optional" /></td>
      </tr>`;
    })
    .join("");

  const error = dashboard?.prayerError;
  const errorElement = element("prayer-error");
  errorElement.classList.toggle("hidden", !error);
  errorElement.textContent = error ?? "";
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function syncAuthInputs(): void {
  if (!settings) return;
  useBuiltinClient = element<HTMLInputElement>("use-builtin-client").checked;
  const clientInput = element<HTMLInputElement>("client-id");
  clientInput.disabled = useBuiltinClient;
  settings.clientId = useBuiltinClient ? null : clientInput.value.trim() || null;
  settings.tenantId = element<HTMLInputElement>("tenant-id").value.trim() || "organizations";
  markDirty();
}

function syncSchedulerInputs(): void {
  if (!settings) return;
  settings.schedulerEnabled = element<HTMLInputElement>("scheduler-enabled").checked;
  settings.timeZone = element<HTMLInputElement>("schedule-timezone").value.trim() || "Africa/Cairo";
  settings.refreshSeconds = Number(element<HTMLInputElement>("refresh-seconds").value) || 240;
  settings.outsideScheduleAction = element<HTMLSelectElement>("outside-action").value;
  const pair = presencePair(element<HTMLSelectElement>("outside-presence"));
  settings.outsideAvailability = pair.availability;
  settings.outsideActivity = pair.activity;
  renderOutsideVisibility();
  markDirty();
}

function syncPrayerInputs(): void {
  if (!settings) return;
  const prayer = settings.prayer;
  prayer.enabled = element<HTMLInputElement>("prayer-enabled").checked;
  prayer.latitude = Number(element<HTMLInputElement>("latitude").value);
  prayer.longitude = Number(element<HTMLInputElement>("longitude").value);
  prayer.timeZone = element<HTMLInputElement>("prayer-timezone").value.trim() || "Africa/Cairo";
  prayer.method = element<HTMLSelectElement>("method-preset").value;
  prayer.fajrAngle = Number(element<HTMLInputElement>("fajr-angle").value);
  prayer.ishaAngle = Number(element<HTMLInputElement>("isha-angle").value);
  prayer.ishaIntervalMinutes = Number(element<HTMLInputElement>("isha-interval").value) || 0;
  prayer.maghribOffsetMinutes = Number(element<HTMLInputElement>("maghrib-offset").value) || 0;
  prayer.asrShadowFactor = Number(element<HTMLSelectElement>("asr-factor").value) || 1;
  prayer.dhuhrAdjustmentMinutes = Number(element<HTMLInputElement>("dhuhr-adjustment").value) || 0;
  prayer.highLatitudeRule = element<HTMLSelectElement>("high-latitude-rule").value;
  markDirty();
}

function applyMethodPreset(): void {
  if (!settings) return;
  const method = element<HTMLSelectElement>("method-preset").value;
  settings.prayer.method = method;
  const preset = METHOD_PRESETS[method];
  if (preset) {
    settings.prayer.fajrAngle = preset.fajr;
    settings.prayer.ishaAngle = preset.isha;
    settings.prayer.ishaIntervalMinutes = preset.ishaInterval;
    element<HTMLInputElement>("fajr-angle").value = String(preset.fajr);
    element<HTMLInputElement>("isha-angle").value = String(preset.isha);
    element<HTMLInputElement>("isha-interval").value = String(preset.ishaInterval);
  }
  markDirty();
}

function collectRuleForm(): FixedRule | null {
  const name = element<HTMLInputElement>("rule-name").value.trim();
  if (!name) {
    toast("Rule name is required", "error");
    return null;
  }
  const days = Array.from(document.querySelectorAll<HTMLInputElement>(".days-picker input[type='checkbox']:checked")).map(
    (input) => input.value,
  );
  const specificDate = element<HTMLInputElement>("rule-date").value || null;
  if (!specificDate && days.length === 0) {
    toast("Choose at least one recurring day or set a specific date", "error");
    return null;
  }
  const pair = presencePair(element<HTMLSelectElement>("rule-presence"));
  const editingId = element<HTMLInputElement>("editing-rule-id").value;
  return {
    id: editingId || crypto.randomUUID(),
    enabled: element<HTMLInputElement>("rule-enabled").checked,
    name,
    days,
    date: specificDate,
    startTime: element<HTMLInputElement>("rule-start-time").value,
    durationMinutes: Number(element<HTMLInputElement>("rule-duration").value),
    availability: pair.availability,
    activity: pair.activity,
    statusMessage: element<HTMLInputElement>("rule-message").value.trim() || null,
    priority: Number(element<HTMLInputElement>("rule-priority").value) || 50,
  };
}

function resetRuleForm(): void {
  element<HTMLInputElement>("editing-rule-id").value = "";
  element<HTMLInputElement>("rule-name").value = "";
  element<HTMLInputElement>("rule-start-time").value = "09:00";
  element<HTMLInputElement>("rule-date").value = "";
  element<HTMLInputElement>("rule-duration").value = "480";
  element<HTMLInputElement>("rule-priority").value = "50";
  element<HTMLInputElement>("rule-enabled").checked = true;
  element<HTMLInputElement>("rule-message").value = "";
  element<HTMLSelectElement>("rule-presence").value = "0";
  document.querySelectorAll<HTMLInputElement>(".days-picker input[type='checkbox']").forEach((input) => {
    input.checked = ["mon", "tue", "wed", "thu", "fri"].includes(input.value);
  });
  element("rule-submit").textContent = "Add rule";
  element("rule-cancel-edit").classList.add("hidden");
}

function editRule(rule: FixedRule): void {
  element<HTMLInputElement>("editing-rule-id").value = rule.id;
  element<HTMLInputElement>("rule-name").value = rule.name;
  element<HTMLInputElement>("rule-start-time").value = rule.startTime;
  element<HTMLInputElement>("rule-date").value = rule.date ?? "";
  element<HTMLInputElement>("rule-duration").value = String(rule.durationMinutes);
  element<HTMLInputElement>("rule-priority").value = String(rule.priority);
  element<HTMLInputElement>("rule-enabled").checked = rule.enabled;
  element<HTMLInputElement>("rule-message").value = rule.statusMessage ?? "";
  element<HTMLSelectElement>("rule-presence").value = String(presenceIndex(rule.availability, rule.activity));
  document.querySelectorAll<HTMLInputElement>(".days-picker input[type='checkbox']").forEach((input) => {
    input.checked = rule.days.includes(input.value);
  });
  element("rule-submit").textContent = "Update rule";
  element("rule-cancel-edit").classList.remove("hidden");
  element<HTMLInputElement>("rule-name").focus();
}

async function saveSettings(showSuccess = true): Promise<boolean> {
  if (!settings) return false;
  syncAuthInputsSilently();
  syncSchedulerInputsSilently();
  syncPrayerInputsSilently();
  try {
    const saved = await invoke<AppSettings>("save_settings", { settings });
    settings = saved;
    dirty = false;
    renderDirty();
    renderSettingsInputs();
    if (showSuccess) toast("Settings saved", "success");
    return true;
  } catch (error) {
    toast(String(error), "error");
    return false;
  }
}

function syncAuthInputsSilently(): void {
  if (!settings) return;
  useBuiltinClient = element<HTMLInputElement>("use-builtin-client").checked;
  settings.clientId = useBuiltinClient ? null : element<HTMLInputElement>("client-id").value.trim() || null;
  settings.tenantId = element<HTMLInputElement>("tenant-id").value.trim() || "organizations";
}

function syncSchedulerInputsSilently(): void {
  if (!settings) return;
  settings.schedulerEnabled = element<HTMLInputElement>("scheduler-enabled").checked;
  settings.timeZone = element<HTMLInputElement>("schedule-timezone").value.trim() || "Africa/Cairo";
  settings.refreshSeconds = Number(element<HTMLInputElement>("refresh-seconds").value) || 240;
  settings.outsideScheduleAction = element<HTMLSelectElement>("outside-action").value;
  const pair = presencePair(element<HTMLSelectElement>("outside-presence"));
  settings.outsideAvailability = pair.availability;
  settings.outsideActivity = pair.activity;
}

function syncPrayerInputsSilently(): void {
  if (!settings) return;
  const prayer = settings.prayer;
  prayer.enabled = element<HTMLInputElement>("prayer-enabled").checked;
  prayer.latitude = Number(element<HTMLInputElement>("latitude").value);
  prayer.longitude = Number(element<HTMLInputElement>("longitude").value);
  prayer.timeZone = element<HTMLInputElement>("prayer-timezone").value.trim() || "Africa/Cairo";
  prayer.method = element<HTMLSelectElement>("method-preset").value;
  prayer.fajrAngle = Number(element<HTMLInputElement>("fajr-angle").value);
  prayer.ishaAngle = Number(element<HTMLInputElement>("isha-angle").value);
  prayer.ishaIntervalMinutes = Number(element<HTMLInputElement>("isha-interval").value) || 0;
  prayer.maghribOffsetMinutes = Number(element<HTMLInputElement>("maghrib-offset").value) || 0;
  prayer.asrShadowFactor = Number(element<HTMLSelectElement>("asr-factor").value) || 1;
  prayer.dhuhrAdjustmentMinutes = Number(element<HTMLInputElement>("dhuhr-adjustment").value) || 0;
  prayer.highLatitudeRule = element<HTMLSelectElement>("high-latitude-rule").value;
}


async function loadLaunchAtLogin(): Promise<void> {
  try {
    const enabled = await invoke<boolean>("get_launch_at_login");
    element<HTMLInputElement>("launch-at-login").checked = enabled;
  } catch (error) {
    console.error(error);
  }
}

async function setLaunchAtLogin(enabled: boolean): Promise<void> {
  const checkbox = element<HTMLInputElement>("launch-at-login");
  checkbox.disabled = true;
  try {
    checkbox.checked = await invoke<boolean>("set_launch_at_login", { enabled });
    toast(enabled ? "Launch at login enabled" : "Launch at login disabled", "success");
  } catch (error) {
    checkbox.checked = !enabled;
    toast(String(error), "error");
  } finally {
    checkbox.disabled = false;
  }
}

async function refreshDashboard(): Promise<void> {
  try {
    dashboard = await invoke<Dashboard>("get_dashboard");
    renderAuth();
    renderPresence();
    renderScheduler();
    renderPrayerTable();
  } catch (error) {
    console.error(error);
  }
}

function bindStaticEvents(): void {
  element("save-settings").addEventListener("click", () => void saveSettings());
  element("reset-settings").addEventListener("click", () => {
    if (!dirty || window.confirm("Discard unsaved changes?")) {
      void loadInitialState().then(() => {
        dirty = false;
        renderDirty();
        toast("Unsaved changes discarded", "neutral");
      });
    }
  });

  ["use-builtin-client", "client-id", "tenant-id"].forEach((id) => {
    element(id).addEventListener("change", syncAuthInputs);
  });

  ["scheduler-enabled", "schedule-timezone", "refresh-seconds", "outside-action", "outside-presence"].forEach((id) => {
    element(id).addEventListener("change", syncSchedulerInputs);
  });

  [
    "prayer-enabled",
    "latitude",
    "longitude",
    "prayer-timezone",
    "fajr-angle",
    "isha-angle",
    "isha-interval",
    "maghrib-offset",
    "asr-factor",
    "dhuhr-adjustment",
    "high-latitude-rule",
  ].forEach((id) => {
    element(id).addEventListener("change", syncPrayerInputs);
  });
  element("method-preset").addEventListener("change", applyMethodPreset);

  element("sign-in").addEventListener("click", () => void beginSignIn());
  element("sign-out").addEventListener("click", () => void signOut());
  element("open-verification").addEventListener("click", () => {
    if (deviceLogin) void openUrl(deviceLogin.verificationUri);
  });
  element("copy-device-code").addEventListener("click", () => void copyDeviceCode());
  element("cancel-device-login").addEventListener("click", () => {
    deviceLogin = null;
    renderDevicePanel();
    void invoke("cancel_device_login");
  });

  element("launch-at-login").addEventListener("change", (event) => {
    if (event.target instanceof HTMLInputElement) void setLaunchAtLogin(event.target.checked);
  });
  element("refresh-presence").addEventListener("click", () => void refreshPresence());
  element("apply-manual-presence").addEventListener("click", () => void applyManualPresence());
  element("clear-presence").addEventListener("click", () => void clearPresence());
  element("preview-prayer-times").addEventListener("click", () => void previewPrayerTimes());

  element("rule-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!settings) return;
    const rule = collectRuleForm();
    if (!rule) return;
    const index = settings.fixedRules.findIndex((item) => item.id === rule.id);
    if (index >= 0) settings.fixedRules[index] = rule;
    else settings.fixedRules.push(rule);
    resetRuleForm();
    renderFixedRules();
    markDirty();
  });
  element("rule-cancel-edit").addEventListener("click", resetRuleForm);

  element("rules-list").addEventListener("click", (event) => {
    if (!settings || !(event.target instanceof HTMLElement)) return;
    const button = event.target.closest<HTMLButtonElement>("button[data-action]");
    if (!button) return;
    const id = button.dataset.id;
    const rule = settings.fixedRules.find((item) => item.id === id);
    if (!rule) return;
    const action = button.dataset.action;
    if (action === "edit") {
      editRule(rule);
    } else if (action === "delete") {
      if (window.confirm(`Delete rule “${rule.name}”?`)) {
        settings.fixedRules = settings.fixedRules.filter((item) => item.id !== id);
        renderFixedRules();
        markDirty();
      }
    } else if (action === "toggle") {
      rule.enabled = !rule.enabled;
      renderFixedRules();
      markDirty();
    }
  });

  element("prayer-table-body").addEventListener("change", (event) => {
    if (!settings || !(event.target instanceof HTMLElement)) return;
    const input = event.target;
    const row = input.closest<HTMLTableRowElement>("tr[data-prayer]");
    const field = input.dataset.field;
    if (!row || !field) return;
    const automation = settings.prayer.prayers.find((item) => item.prayer === row.dataset.prayer);
    if (!automation) return;

    if (field === "enabled" && input instanceof HTMLInputElement) automation.enabled = input.checked;
    if (field === "offsetMinutes" && input instanceof HTMLInputElement) automation.offsetMinutes = Number(input.value) || 0;
    if (field === "durationMinutes" && input instanceof HTMLInputElement) automation.durationMinutes = Number(input.value) || 25;
    if (field === "presence" && input instanceof HTMLSelectElement) {
      const pair = presencePair(input);
      automation.availability = pair.availability;
      automation.activity = pair.activity;
    }
    if (field === "statusMessage" && input instanceof HTMLInputElement) {
      automation.statusMessage = input.value.trim() || null;
    }
    markDirty();
  });
}

async function beginSignIn(): Promise<void> {
  if (!settings) return;
  syncAuthInputsSilently();
  if (!useBuiltinClient && !settings.clientId) {
    toast("Enter your Azure application (client) ID or use the built-in app", "error");
    return;
  }
  if (!(await saveSettings(false))) return;
  try {
    deviceLogin = await invoke<DeviceLoginInfo>("begin_device_login");
    renderDevicePanel();
    toast("Device sign-in started", "success");
    void openUrl(deviceLogin.verificationUri).catch(() => undefined);
  } catch (error) {
    toast(String(error), "error");
  }
}

async function signOut(): Promise<void> {
  try {
    await invoke("sign_out");
    deviceLogin = null;
    renderDevicePanel();
    toast("Signed out", "success");
    await refreshDashboard();
  } catch (error) {
    toast(String(error), "error");
  }
}

async function copyDeviceCode(): Promise<void> {
  if (!deviceLogin) return;
  try {
    await navigator.clipboard.writeText(deviceLogin.userCode);
    toast("Device code copied", "success");
  } catch {
    toast("Could not copy the code automatically", "error");
  }
}

function renderDevicePanel(): void {
  const panel = element("device-login-panel");
  panel.classList.toggle("hidden", !deviceLogin);
  if (!deviceLogin) return;
  element("device-code").textContent = deviceLogin.userCode;
  element("device-login-expiry").textContent = `Code expires ${formatDateTime(deviceLogin.expiresAt)}`;
}

async function refreshPresence(): Promise<void> {
  try {
    const presence = await invoke<PresenceInfo>("refresh_presence");
    if (dashboard) dashboard.presence = presence;
    renderPresence();
    toast("Presence refreshed", "success");
  } catch (error) {
    toast(String(error), "error");
  }
}

async function applyManualPresence(): Promise<void> {
  const pair = presencePair(element<HTMLSelectElement>("manual-presence"));
  const request = {
    availability: pair.availability,
    activity: pair.activity,
    durationMinutes: Number(element<HTMLInputElement>("manual-duration").value) || 15,
    statusMessage: element<HTMLInputElement>("manual-message").value.trim() || null,
  };
  try {
    await invoke("apply_presence_now", { request });
    toast("Manual presence applied", "success");
    await refreshDashboard();
  } catch (error) {
    toast(String(error), "error");
  }
}

async function clearPresence(): Promise<void> {
  try {
    await invoke("clear_presence_now");
    toast("This app’s Teams presence session was cleared", "success");
    await refreshDashboard();
  } catch (error) {
    toast(String(error), "error");
  }
}

async function previewPrayerTimes(): Promise<void> {
  if (!(await saveSettings(false))) return;
  const date = element<HTMLInputElement>("preview-date").value || null;
  try {
    previewTimes = await invoke<PrayerTimeInfo[]>("preview_prayer_times", { date });
    renderPrayerTable();
    toast("Prayer times updated", "success");
  } catch (error) {
    toast(String(error), "error");
  }
}

async function loadInitialState(): Promise<void> {
  settings = await invoke<AppSettings>("get_settings");
  renderSettingsInputs();
  await Promise.all([refreshDashboard(), loadLaunchAtLogin()]);
}

async function setupEventListeners(): Promise<void> {
  await listen<SchedulerSnapshot>("scheduler-updated", (event) => {
    if (dashboard) {
      dashboard.scheduler = event.payload;
      renderScheduler();
    }
  });
  await listen<AuthState>("auth-changed", (event) => {
    if (dashboard) {
      dashboard.auth = event.payload;
      renderAuth();
    }
  });
  await listen<DeviceLoginFinished>("device-login-finished", (event) => {
    const result = event.payload;
    if (result.success) {
      deviceLogin = null;
      renderDevicePanel();
      toast("Microsoft account connected", "success");
      void refreshDashboard();
    } else if (result.error && result.error !== "Sign-in cancelled") {
      toast(result.error, "error");
    }
    void refreshDashboard();
  });
}

window.addEventListener("DOMContentLoaded", () => {
  populatePresenceSelects();
  bindStaticEvents();
  resetRuleForm();
  void loadInitialState().catch((error) => toast(String(error), "error"));
  void setupEventListeners();
  window.setInterval(() => void refreshDashboard(), 30_000);
});
