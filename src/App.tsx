import * as React from "react";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { BellRing, CalendarDays, CircleAlert, Link2, Moon, MoonStar, SlidersHorizontal, Sun, SunMedium } from "lucide-react";
import { DrawnCheck } from "./components/layout";
import { Logo } from "./components/logo";
import { Button } from "./components/ui/button";
import { Switch } from "./components/ui/switch";
import { Advanced } from "./features/advanced";
import { Connection } from "./features/connection";
import { Onboarding, type WorkPreset } from "./features/onboarding";
import { Overview, type ManualDraft } from "./features/overview";
import { Prayer } from "./features/prayer";
import { Schedule } from "./features/schedule";
import { switchDaylight, useExit } from "./lib/motion";
import { apiInvoke, getAppVersion, listenEvent, openExternal } from "./lib/tauri";
import type { AppSettings, AuthState, Dashboard, DayPreview, DeviceLoginFinished, DeviceLoginInfo, PrayerTimeInfo, SchedulerSnapshot, UpdateCheckResult, WindowInfo } from "./lib/types";
import { cn, localDate, presencePair, waitingRule } from "./lib/utils";

type Section = "overview" | "schedule" | "prayer" | "connection" | "advanced";
type ToastKind = "success" | "error" | "neutral";
type Toast = { id: number; message: string; kind: ToastKind; undo?: () => void } | null;

const sections: Array<{ id: Section; label: string; icon: typeof Sun }> = [
  { id: "overview", label: "Overview", icon: SunMedium },
  { id: "schedule", label: "Schedule", icon: CalendarDays },
  { id: "prayer", label: "Prayer times", icon: MoonStar },
  { id: "connection", label: "Connection", icon: Link2 },
  { id: "advanced", label: "Advanced", icon: SlidersHorizontal },
];
const onMac = /mac/i.test(navigator.userAgent);

function requestedSection(): Section {
  const requested = new URLSearchParams(window.location.search).get("section");
  return sections.find((item) => item.id === requested)?.id ?? "overview";
}

export default function App() {
  const [section, setSection] = useState<Section>(requestedSection);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [deviceLogin, setDeviceLogin] = useState<DeviceLoginInfo | null>(null);
  const [previewTimes, setPreviewTimes] = useState<{ date: string; times: PrayerTimeInfo[] } | null>(null);
  const [previewDate, setPreviewDate] = useState("");
  const [week, setWeek] = useState<DayPreview[] | null>(null);
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [toast, setToast] = useState<Toast>(null);
  const [now, setNow] = useState(new Date());
  const [manual, setManual] = useState<ManualDraft>({ presence: "0", minutes: 15, message: "" });
  const [loading, setLoading] = useState(true);
  const [useBuiltinClient, setUseBuiltinClient] = useState(true);
  const [theme, setTheme] = useState<"dark" | "light">(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"));
  const [appVersion, setAppVersion] = useState("…");
  const [updateState, setUpdateState] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const scroller = React.useRef<HTMLDivElement>(null);
  const shownToast = useExit(toast);
  const saveBar = useExit(dirty ? true : null);

  function toggleTheme(event: React.MouseEvent<HTMLButtonElement>) {
    const next = theme === "dark" ? "light" : "dark";
    const icon = event.currentTarget.firstElementChild ?? event.currentTarget;
    switchDaylight(next === "dark", icon, () => {
      document.documentElement.classList.toggle("dark", next === "dark");
      flushSync(() => setTheme(next));
    });
    try { localStorage.setItem("theme", next); } catch { /* private mode */ }
  }
  function open(next: Section) { setSection(next); scroller.current?.scrollTo(0, 0); }

  function notify(message: string, kind: ToastKind = "neutral", undo?: () => void) {
    const id = Date.now() + Math.random();
    setToast({ id, message, kind, undo });
    window.setTimeout(() => setToast((current) => (current?.id === id ? null : current)), 4300);
  }
  function mutateSettings(update: (draft: AppSettings) => void) {
    setSettings((current) => {
      if (!current) return current;
      const copy = structuredClone(current);
      update(copy);
      return copy;
    });
    setDirty(true);
  }
  async function refreshDashboard() { try { setDashboard(await apiInvoke<Dashboard>("get_dashboard")); } catch (error) { console.error(error); } }
  async function refreshWeek() { try { setWeek(await apiInvoke<DayPreview[]>("get_schedule_preview", { days: 7 })); } catch (error) { console.error(error); } }

  async function saveSettings(showSuccess = true) {
    if (!settings) return false;
    try {
      const payload = structuredClone(settings);
      if (useBuiltinClient) payload.clientId = null;
      const saved = await apiInvoke<AppSettings>("save_settings", { settings: payload });
      setSettings(saved);
      setUseBuiltinClient(!saved.clientId);
      setDirty(false);
      if (showSuccess) notify("Changes saved", "success");
      void refreshWeek();
      void refreshDashboard();
      return true;
    } catch (error) {
      notify(String(error), "error");
      return false;
    }
  }
  async function discardChanges() {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    try {
      const saved = await apiInvoke<AppSettings>("get_settings");
      setSettings(saved);
      setUseBuiltinClient(!saved.clientId);
      setDirty(false);
      notify("Changes discarded");
    } catch (error) { notify(String(error), "error"); }
  }

  const today = localDate(now, settings?.timeZone);

  useEffect(() => { void getAppVersion().then(setAppVersion); }, []);
  useEffect(() => {
    void Promise.all([
      apiInvoke<AppSettings>("get_settings").then((loaded) => { setSettings(loaded); setUseBuiltinClient(!loaded.clientId); }),
      refreshDashboard(),
      refreshWeek(),
      apiInvoke<boolean>("get_launch_at_login").then(setLaunchAtLogin).catch(() => undefined),
    ]).catch((error) => console.error(error)).finally(() => setLoading(false));
    const poll = window.setInterval(() => void refreshDashboard(), 30000);
    const clock = window.setInterval(() => setNow(new Date()), 1000);
    return () => { window.clearInterval(poll); window.clearInterval(clock); };
  }, []);
  useEffect(() => {
    let alive = true;
    const cleanups: Array<() => void> = [];
    const listen = <T,>(event: string, handler: (payload: T) => void) => void listenEvent<T>(event, ({ payload }) => handler(payload)).then((stop) => { if (alive) cleanups.push(stop); else stop(); });
    listen<SchedulerSnapshot>("scheduler-updated", (scheduler) => setDashboard((current) => (current ? { ...current, scheduler } : current)));
    listen<AuthState>("auth-changed", (auth) => setDashboard((current) => (current ? { ...current, auth } : current)));
    listen<UpdateCheckResult>("update-state", (state) => {
      setUpdateState(state);
      if (state.status === "downloading") notify(`Downloading version ${state.version}. You can stop the restart when it is ready.`);
    });
    listen<DeviceLoginFinished>("device-login-finished", ({ success, error }) => {
      if (success) { setDeviceLogin(null); notify("Microsoft account connected", "success"); }
      else if (error && error !== "Sign-in cancelled") notify(error, "error");
      void refreshDashboard();
    });
    return () => { alive = false; cleanups.forEach((stop) => stop()); };
  }, []);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void saveSettings(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [settings, useBuiltinClient]);
  // The preview starts at today, so it goes stale at midnight as well as on edits.
  useEffect(() => { if (section === "schedule" || section === "overview") void refreshWeek(); }, [section, today]);

  async function signIn() {
    if (!settings) return;
    if (!useBuiltinClient && !settings.clientId?.trim()) return notify("Enter your application ID, or use the built-in client", "error");
    if (!(await saveSettings(false))) return;
    try {
      const info = await apiInvoke<DeviceLoginInfo>("begin_device_login");
      setDeviceLogin(info);
      void openExternal(info.verificationUri).catch(() => undefined);
    } catch (error) { notify(String(error), "error"); }
  }
  async function attempt(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      notify(success, "success");
      await refreshDashboard();
    } catch (error) { notify(String(error), "error"); }
  }
  const signOut = () => attempt(async () => { await apiInvoke("sign_out"); setDeviceLogin(null); }, "Signed out");
  async function refreshPresence() {
    try {
      const presence = await apiInvoke<Dashboard["presence"]>("refresh_presence");
      setDashboard((current) => (current ? { ...current, presence } : current));
      notify("Status refreshed", "success");
    } catch (error) { notify(String(error), "error"); }
  }
  function applyManual() {
    const pair = presencePair(manual.presence);
    return attempt(() => apiInvoke("apply_presence_now", { request: { availability: pair.availability, activity: pair.activity, durationMinutes: manual.minutes, statusMessage: manual.message.trim() || null } }), `Showing ${pair.label} for ${manual.minutes} min`);
  }
  const clearPresence = () => attempt(() => apiInvoke("clear_presence_now"), settings?.presenceBackend === "teamsApp" ? "Status reset" : "Status cleared");
  const pauseAutomation = (mode: string) => attempt(() => apiInvoke("pause_automation", { mode }), "Automation paused");
  const resumeAutomation = () => attempt(() => apiInvoke("resume_automation"), "Automation resumed");
  async function applyTestPresence() {
    if (!(await saveSettings(false))) return;
    await attempt(
      () => apiInvoke("apply_presence_now", { request: { availability: "Available", activity: "Available", durationMinutes: 15, statusMessage: "Testing Teams Presence Manager" } }),
      settings?.presenceBackend === "teamsApp" ? "Teams now shows you as Available" : "Sent. Teams can take a few minutes to show it",
    );
  }
  async function previewPrayer() {
    if (!(await saveSettings(false))) return;
    try {
      setPreviewTimes({ date: previewDate, times: await apiInvoke<PrayerTimeInfo[]>("preview_prayer_times", { date: previewDate || null }) });
      notify("Prayer times updated", "success");
    } catch (error) { notify(String(error), "error"); }
  }
  async function toggleLaunch(enabled: boolean) {
    setLaunchAtLogin(enabled);
    try {
      setLaunchAtLogin(await apiInvoke<boolean>("set_launch_at_login", { enabled }));
      notify(enabled ? "Launch at login is on" : "Launch at login is off", "success");
    } catch (error) { setLaunchAtLogin(!enabled); notify(String(error), "error"); }
  }
  async function checkForUpdates() {
    setCheckingUpdates(true);
    try {
      const result = await apiInvoke<UpdateCheckResult>("check_updates");
      setUpdateState(result);
      if (result.status === "up-to-date") notify("You have the latest version", "success");
      else if (result.status === "error") notify(`Update check failed: ${result.message ?? "unknown error"}`, "error");
    } catch (error) { notify(String(error), "error"); } finally { setCheckingUpdates(false); }
  }
  async function disableSource(source: WindowInfo) {
    if (!settings) return;
    const draft = structuredClone(settings);
    const target = source.ruleId ? draft.fixedRules.find((rule) => rule.id === source.ruleId) : draft.prayer.prayers.find((prayer) => prayer.prayer === source.prayer);
    if (!target) return;
    target.enabled = false;
    try {
      setSettings(await apiInvoke<AppSettings>("save_settings", { settings: draft }));
      setDirty(false);
      notify(`${source.label} turned off. Turn it back on under ${source.ruleId ? "Schedule" : "Prayer times"}.`);
      void refreshWeek();
      void refreshDashboard();
    } catch (error) { notify(String(error), "error"); }
  }
  async function completeOnboarding(preset: WorkPreset | null) {
    if (!settings) return;
    const draft = structuredClone(settings);
    draft.onboardingCompleted = true;
    if (preset?.enabled) {
      const [startHour, startMinute] = preset.start.split(":").map(Number);
      const [endHour, endMinute] = preset.end.split(":").map(Number);
      const duration = endHour * 60 + endMinute - (startHour * 60 + startMinute);
      if (duration < 5) return notify("Work has to end after it starts", "error");
      draft.fixedRules.push({ id: crypto.randomUUID(), enabled: true, name: "Work hours", days: preset.days.length ? preset.days : ["mon", "tue", "wed", "thu", "fri"], date: null, startTime: preset.start, durationMinutes: duration, availability: "Available", activity: "Available", statusMessage: "Working, back around {end}", priority: 50 });
    }
    try {
      const saved = await apiInvoke<AppSettings>("save_settings", { settings: draft });
      setSettings(saved);
      setUseBuiltinClient(!saved.clientId);
      setDirty(false);
      notify(preset ? "Setup complete" : "Setup skipped. You can change everything later", "success");
      void refreshDashboard();
      void refreshWeek();
    } catch (error) { notify(String(error), "error"); }
  }

  if (loading) return <div className="grid h-full place-items-center text-ink-faint">Loading your schedule…</div>;
  if (!settings) return <div className="grid h-full place-items-center px-8 text-center text-busy-ink">Your settings could not be loaded. Quit the app from the tray and open it again.</div>;

  const toastView = shownToast.shown && <ToastView key={shownToast.shown.id} toast={shownToast.shown} leaving={shownToast.leaving} raised={dirty} onDismiss={() => setToast(null)} />;
  if (!settings.onboardingCompleted) {
    return (
      <>
        <Onboarding settings={settings} mutateSettings={mutateSettings} dashboard={dashboard} deviceLogin={deviceLogin} setDeviceLogin={setDeviceLogin} onSignIn={() => void signIn()} launchAtLogin={launchAtLogin} onToggleLaunch={(enabled) => void toggleLaunch(enabled)} onTest={() => void applyTestPresence()} onComplete={(preset) => void completeOnboarding(preset)} notify={notify} />
        {toastView}
      </>
    );
  }

  const scheduler = dashboard?.scheduler;
  const paused = !!scheduler?.pausedUntil && new Date(scheduler.pausedUntil) > now;
  const overridden = !!scheduler?.manualOverrideUntil && new Date(scheduler.manualOverrideUntil) > now;
  const staleAfter = Math.max(settings.refreshSeconds * 2, 600) * 1000;
  const staleWrite = settings.presenceBackend !== "teamsApp" && settings.schedulerEnabled && !paused && !overridden && !!scheduler?.activeLabel && !waitingRule(scheduler.activeLabel) && !!scheduler.lastWriteAt && now.getTime() - new Date(scheduler.lastWriteAt).getTime() > staleAfter;
  const automation = !settings.schedulerEnabled ? "Off" : scheduler?.lastError ? "Needs attention" : paused ? "Paused" : "On";

  return (
    <div className="flex h-full overflow-hidden">
      <aside className="flex w-[64px] shrink-0 flex-col bg-rail wide:w-[216px]">
        <div className="logo-spot flex h-[68px] items-center gap-3 px-3.5 wide:px-5">
          <Logo className="size-9" />
          <div className="hidden min-w-0 leading-tight wide:block"><div className="font-semibold">Presence Manager</div><div className="text-xs text-ink-faint">for Microsoft Teams</div></div>
        </div>
        <nav aria-label="Main" className="relative flex flex-1 flex-col gap-0.5 px-2.5 pt-2">
          {/* One marker slides between the pages: each row is 40px tall with a 2px gap. */}
          <span aria-hidden className="absolute inset-x-2.5 top-2 h-10 rounded-md bg-surface transition-transform duration-300 ease-out" style={{ transform: `translateY(${sections.findIndex((item) => item.id === section) * 42}px)` }} />
          {sections.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" title={label} aria-current={section === id ? "page" : undefined} onClick={() => open(id)} className={cn("relative flex h-10 w-full shrink-0 items-center justify-center gap-3 rounded-md font-medium transition-colors wide:justify-start wide:px-3 fx-grow", section === id ? "text-ink" : "text-ink-soft hover:bg-ink/[.05] hover:text-ink")}>
              <Icon aria-hidden className="size-[18px] shrink-0" /><span className="sr-only wide:not-sr-only">{label}</span>
            </button>
          ))}
        </nav>
        <div className="flex flex-col items-center gap-3 px-2.5 pb-4 wide:items-stretch wide:px-5">
          <div className="flex items-center justify-between gap-3" title={`Automation: ${automation}`}>
            <div className="hidden wide:block"><div className="font-medium">Automation</div><div className={cn("text-xs", automation === "Needs attention" ? "font-medium text-busy-ink" : "text-ink-faint")}>{automation}</div></div>
            <Switch aria-label="Automation" checked={settings.schedulerEnabled} onCheckedChange={(checked) => mutateSettings((draft) => { draft.schedulerEnabled = checked; })} />
          </div>
          <button type="button" onClick={toggleTheme} aria-label={theme === "dark" ? "Light theme" : "Dark theme"} title={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"} className="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm text-ink-soft transition-colors hover:bg-ink/[.05] hover:text-ink wide:-mx-2.5">
            <span className="grid"><Sun data-shown={theme === "dark"} className="theme-icon" /><Moon data-shown={theme !== "dark"} className="theme-icon" /></span><span className="hidden wide:inline">{theme === "dark" ? "Light theme" : "Dark theme"}</span>
          </button>
        </div>
      </aside>

      <main className="relative min-w-0 flex-1">
        <div ref={scroller} className="h-full overflow-y-auto">
          {section === "overview" && <Overview settings={settings} dashboard={dashboard} week={week} now={now} paused={paused} overridden={overridden} staleWrite={staleWrite} manual={manual} setManual={setManual} onRefresh={refreshPresence} onApply={() => void applyManual()} onClear={() => void clearPresence()} onPause={(mode) => void pauseAutomation(mode)} onResume={() => void resumeAutomation()} onDisableSource={(source) => void disableSource(source)} onConnect={() => open("connection")} />}
          {section === "schedule" && <Schedule settings={settings} mutateSettings={mutateSettings} notify={notify} week={week} now={now} onOpenPrayer={() => open("prayer")} />}
          {section === "prayer" && <Prayer settings={settings} dashboard={dashboard} mutateSettings={mutateSettings} previewTimes={previewTimes} previewDate={previewDate} setPreviewDate={setPreviewDate} onPreview={() => void previewPrayer()} today={today} />}
          {section === "connection" && <Connection settings={settings} dashboard={dashboard} mutateSettings={mutateSettings} deviceLogin={deviceLogin} setDeviceLogin={setDeviceLogin} useBuiltinClient={useBuiltinClient} setUseBuiltinClient={setUseBuiltinClient} onSignIn={() => void signIn()} onSignOut={() => void signOut()} notify={notify} />}
          {section === "advanced" && <Advanced settings={settings} dashboard={dashboard} mutateSettings={mutateSettings} launchAtLogin={launchAtLogin} onToggleLaunch={(enabled) => void toggleLaunch(enabled)} appVersion={appVersion} updateState={updateState} checkingUpdates={checkingUpdates} onCheckUpdates={() => void checkForUpdates()} />}
        </div>
        {saveBar.shown && (
          <div className="pointer-events-none absolute inset-x-0 bottom-5 z-40 flex justify-center px-4">
            <div className={cn("flex items-center gap-2 rounded-xl border border-line bg-surface p-2 pl-5 shadow-[var(--lift)]", saveBar.leaving ? "sink" : "rise pointer-events-auto")}>
              <span className="mr-3 flex items-center gap-2.5 font-medium"><span className="size-2 rounded-full bg-away" />Unsaved changes</span>
              <Button variant="quiet" onClick={() => void discardChanges()}>Discard</Button>
              <Button title={onMac ? "⌘S" : "Ctrl+S"} onClick={() => void saveSettings()}>Save changes</Button>
            </div>
          </div>
        )}
      </main>
      {toastView}
    </div>
  );
}

function ToastView({ toast, leaving, raised, onDismiss }: { toast: NonNullable<Toast>; leaving: boolean; raised: boolean; onDismiss: () => void }) {
  const Icon = toast.kind === "success" ? DrawnCheck : toast.kind === "error" ? CircleAlert : BellRing;
  return (
    <div role={toast.kind === "error" ? "alert" : "status"} className={cn(leaving ? "sink" : "rise", "fixed right-5 z-[60] flex max-w-[380px] items-center gap-3 rounded-lg bg-ink px-4 py-3 text-ink-inverse shadow-[var(--lift)] transition-[bottom] duration-300 ease-out", raised ? "bottom-24" : "bottom-5")}>
      <Icon className={cn("size-4 shrink-0", toast.kind === "success" && "text-available", toast.kind === "error" && "text-busy")} />
      <span className="min-w-0">{toast.message}</span>
      {toast.undo && <button type="button" className="-my-1 ml-1 shrink-0 rounded-md px-2 py-1 font-semibold underline underline-offset-2 hover:opacity-80" onClick={() => { toast.undo?.(); onDismiss(); }}>Undo</button>}
    </div>
  );
}
