import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { sunDay, zoneOffsetMinutes } from "./sun";
import type { AppSettings, Dashboard, DayPreview, DeviceLoginInfo, PrayerTimeInfo, WindowInfo } from "./types";
import { localDate, minuteOfDay, parseClock, resolveDay, toClock } from "./utils";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// ---------------------------------------------------------------------------
// Browser preview: a self-consistent stand-in for the backend, so `npm run dev`
// shows a believable day without Tauri. Add ?onboarding to see first-run setup.
// ---------------------------------------------------------------------------
const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const capitalize = (value: string) => value[0].toUpperCase() + value.slice(1);
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

let demoSettings: AppSettings = {
  schemaVersion: 1, presenceBackend: "graph", clientId: null, tenantId: "organizations", schedulerEnabled: true, timeZone: "Africa/Cairo", refreshSeconds: 240,
  outsideScheduleAction: "clear", outsideAvailability: "Away", outsideActivity: "Away",
  fixedRules: [
    { id: "demo-work", enabled: true, name: "Work hours", days: ["sun", "mon", "tue", "wed", "thu"], date: null, startTime: "09:00", durationMinutes: 480, availability: "Available", activity: "Available", statusMessage: "Working, back around {end}", priority: 50 },
    { id: "demo-lunch", enabled: true, name: "Lunch break", days: ["sun", "mon", "tue", "wed", "thu"], date: null, startTime: "13:00", durationMinutes: 45, availability: "Away", activity: "Away", statusMessage: "Lunch, back around {end}", priority: 60 },
    { id: "demo-focus", enabled: false, name: "Focus time", days: ["mon", "wed"], date: null, startTime: "10:00", durationMinutes: 90, availability: "DoNotDisturb", activity: "Presenting", statusMessage: "Focus time, back around {end}", priority: 70 },
  ],
  prayer: {
    enabled: true, latitude: 30.0444, longitude: 31.2357, timeZone: "Africa/Cairo", method: "egypt", fajrAngle: 19.5, ishaAngle: 17.5, ishaIntervalMinutes: 0, maghribOffsetMinutes: 0, asrShadowFactor: 1, highLatitudeRule: "middleOfNight", dhuhrAdjustmentMinutes: 0,
    prayers: PRAYERS.map((prayer, i) => ({ prayer, enabled: prayer !== "sunrise", offsetMinutes: 0, durationMinutes: [20, 15, 30, 25, 25, 30][i], availability: "DoNotDisturb", activity: "Presenting", statusMessage: "{prayer} prayer, back around {end}", priority: 80 })),
  },
  onboardingCompleted: typeof window !== "undefined" && !new URLSearchParams(window.location.search).has("onboarding"),
  showMessageWhenMessaged: true,
};
let demoPausedUntil: string | null = null;
let demoOverride: { availability: string; activity: string; message: string | null; until: string } | null = null;

/** Minute of the day when the sun passes each prayer's altitude. */
function demoPrayerMinutes(date: string): Record<string, number> {
  const { prayer, timeZone } = demoSettings;
  const { samples, peak } = sunDay(date, timeZone, prayer.latitude, prayer.longitude);
  const noon = samples.indexOf(peak);
  const crossing = (altitude: number, rising: boolean) => {
    for (let i = rising ? 1 : noon + 1; i < samples.length; i++) {
      const [before, after] = [samples[i - 1] - altitude, samples[i] - altitude];
      if (rising ? before < 0 && after >= 0 : before >= 0 && after < 0) return Math.round((i - 1 + before / (before - after)) * 5);
    }
    return noon * 5;
  };
  const degrees = 180 / Math.PI;
  const asr = Math.atan(1 / (prayer.asrShadowFactor + Math.tan((90 - peak) / degrees))) * degrees;
  return { fajr: crossing(-prayer.fajrAngle, true), sunrise: crossing(-0.833, true), dhuhr: noon * 5, asr: crossing(asr, false), maghrib: crossing(-0.833, false), isha: crossing(-prayer.ishaAngle, false) };
}

function demoPreview(count: number): DayPreview[] {
  const zone = demoSettings.timeZone;
  return Array.from({ length: count }, (_, offset) => {
    const date = localDate(new Date(Date.now() + offset * 86_400_000), zone);
    const noon = new Date(`${date}T12:00:00Z`);
    const midnight = noon.getTime() - (720 + zoneOffsetMinutes(noon, zone)) * 60_000;
    const at = (minute: number) => new Date(midnight + minute * 60_000).toISOString();
    const windows: WindowInfo[] = [];
    for (const rule of demoSettings.fixedRules) {
      if (!rule.enabled || (rule.date ? rule.date !== date : !rule.days.includes(DAY_KEYS[noon.getUTCDay()]))) continue;
      const start = parseClock(rule.startTime) ?? 0;
      const end = start + rule.durationMinutes;
      windows.push({ key: `fixed:${rule.id}:${date}`, label: rule.name, kind: "fixed", start: at(start), end: at(end), availability: rule.availability, activity: rule.activity, statusMessage: rule.statusMessage, priority: rule.priority, ruleId: rule.id, prayer: null, startMinutes: start, endMinutes: end });
    }
    const times = demoPrayerMinutes(date);
    for (const item of demoSettings.prayer.enabled ? demoSettings.prayer.prayers : []) {
      if (!item.enabled) continue;
      const start = times[item.prayer] + item.offsetMinutes;
      const end = start + item.durationMinutes;
      windows.push({ key: `prayer:${item.prayer}:${date}`, label: `${capitalize(item.prayer)} prayer`, kind: "prayer", start: at(start), end: at(end), availability: item.availability, activity: item.activity, statusMessage: item.statusMessage, priority: item.priority, ruleId: null, prayer: item.prayer, startMinutes: start, endMinutes: end });
    }
    return { date, windows: windows.sort((a, b) => a.startMinutes - b.startMinutes) };
  });
}

function demoTimes(date?: string | null): PrayerTimeInfo[] {
  const day = date || localDate(new Date(), demoSettings.timeZone);
  const minutes = demoPrayerMinutes(day);
  return demoSettings.prayer.prayers.map((item) => ({ prayer: item.prayer, displayName: capitalize(item.prayer), time: new Date().toISOString(), localTime: toClock(minutes[item.prayer]), enabled: item.enabled, offsetMinutes: item.offsetMinutes, durationMinutes: item.durationMinutes }));
}

function demoDashboard(): Dashboard {
  const now = new Date();
  const zone = demoSettings.timeZone;
  const days = demoPreview(7);
  const minute = minuteOfDay(now, zone);
  const active = demoSettings.schedulerEnabled ? resolveDay(days[0].windows).find((segment) => segment.from <= minute && segment.to > minute)?.window : undefined;
  const message = demoOverride ? demoOverride.message : active?.statusMessage?.replace("{end}", toClock(active.endMinutes)).replace("{prayer}", active.label.replace(" prayer", "")) ?? null;
  return {
    auth: { signedIn: true, userLabel: "Sam Rivera", expiresAt: minutesFromNow(120), scope: null, clientId: "builtin", tenantId: "organizations", usesBuiltinClient: true, pendingDeviceLogin: false },
    scheduler: {
      enabled: demoSettings.schedulerEnabled, running: true, lastTickAt: minutesFromNow(-0.75), activeLabel: active?.label ?? null, activeUntil: active?.end ?? null, activeAvailability: active?.availability ?? null, activeActivity: active?.activity ?? null,
      lastWriteAt: minutesFromNow(-2), lastError: null, lastErrorAt: null, totalWrites: 18, lastEvent: active ? `Applied ${active.label}` : "Cleared presence", manualOverrideUntil: demoOverride?.until ?? null, pausedUntil: demoPausedUntil, consecutiveFailures: 0,
      nextWindows: days.flatMap((day) => day.windows).filter((window) => new Date(window.start) > now).slice(0, 8),
    },
    presence: { availability: demoOverride?.availability ?? active?.availability ?? "Away", activity: demoOverride?.activity ?? active?.activity ?? "Away", statusMessage: message ? { message: { content: message, contentType: "text" } } : null },
    profile: { displayName: "Sam Rivera", userPrincipalName: "sam@example.com" }, presenceError: null, prayerTimesToday: demoTimes(), prayerError: null,
  };
}

function demoInvoke(command: string, args: Record<string, unknown> = {}): unknown {
  switch (command) {
    case "get_settings": return structuredClone(demoSettings);
    case "save_settings": demoSettings = structuredClone(args.settings as AppSettings); return structuredClone(demoSettings);
    case "get_dashboard": return demoDashboard();
    case "refresh_presence": return demoDashboard().presence;
    case "get_schedule_preview": return demoPreview(7);
    case "preview_prayer_times": return demoTimes(args.date as string | null);
    case "get_launch_at_login": return true;
    case "set_launch_at_login": return args.enabled;
    case "pause_automation": demoPausedUntil = minutesFromNow(args.mode === "30m" ? 30 : 60); return null;
    case "resume_automation": demoPausedUntil = null; return null;
    case "apply_presence_now": {
      const request = args.request as { availability: string; activity: string; durationMinutes: number; statusMessage: string | null };
      demoOverride = { availability: request.availability, activity: request.activity, message: request.statusMessage, until: minutesFromNow(request.durationMinutes) };
      return null;
    }
    case "clear_presence_now": demoOverride = null; return null;
    case "begin_device_login": return { id: "demo", userCode: "F8KD2QPV", verificationUri: "about:blank", expiresAt: minutesFromNow(15), intervalSeconds: 5, message: null } satisfies DeviceLoginInfo;
    case "check_updates": return { status: "up-to-date", version: null, message: null };
    case "get_rollback_options": return { versions: [{ version: "0.2.6", publishedAt: minutesFromNow(-1440) }, { version: "0.2.5", publishedAt: minutesFromNow(-2880) }], heldVersion: null };
    case "roll_back": return { status: "error", version: null, message: "Not available in the demo" };
    default: return null;
  }
}

export async function apiInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (inTauri) return invoke<T>(command, args);
  await new Promise((resolve) => setTimeout(resolve, 80));
  return demoInvoke(command, args) as T;
}
export async function getAppVersion():Promise<string> { if(inTauri) return getVersion(); return "dev"; }
export function listenEvent<T>(event:string,handler:(event:{payload:T})=>void):Promise<()=>void> {
  if(inTauri) return listen<T>(event,handler);
  if(event==="update-countdown") handler({payload:{version:"0.5.0",secondsLeft:42} as T});
  return Promise.resolve(()=>undefined);
}
export async function openExternal(url:string) { if(inTauri) await openUrl(url); else if(url!=="about:blank") window.open(url,"_blank","noopener"); }
