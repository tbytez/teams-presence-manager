import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";
import type { WindowInfo } from "./types";
import { validZone, zonedParts } from "./sun";

// tailwind-merge must know the custom size, or `text-2xs` is mistaken for a colour.
const twMerge = extendTailwindMerge({ extend: { classGroups: { "font-size": [{ text: ["2xs"] }] } } });
export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)); }

export const PRESENCE_OPTIONS = [
  { label: "Available", availability: "Available", activity: "Available" },
  { label: "Busy", availability: "Busy", activity: "InACall" },
  { label: "Conference call", availability: "Busy", activity: "InAConferenceCall" },
  { label: "Be right back", availability: "BeRightBack", activity: "BeRightBack" },
  { label: "Away", availability: "Away", activity: "Away" },
  { label: "Do not disturb", availability: "DoNotDisturb", activity: "Presenting" },
];

export const METHOD_PRESETS: Record<string, { label: string; fajr: number; isha: number; ishaInterval: number }> = {
  egypt: { label: "Egyptian General Authority", fajr: 19.5, isha: 17.5, ishaInterval: 0 },
  mwl: { label: "Muslim World League", fajr: 18, isha: 17, ishaInterval: 0 },
  isna: { label: "ISNA", fajr: 15, isha: 15, ishaInterval: 0 },
  makkah: { label: "Umm al-Qura", fajr: 18.5, isha: 17.5, ishaInterval: 90 },
  karachi: { label: "Karachi", fajr: 18, isha: 18, ishaInterval: 0 },
};

export function presenceIndex(availability: string, activity: string) {
  const index = PRESENCE_OPTIONS.findIndex((option) => option.availability === availability && option.activity === activity);
  return index >= 0 ? index : 0;
}
export function presencePair(index: string | number) { return PRESENCE_OPTIONS[Number(index)] ?? PRESENCE_OPTIONS[0]; }

export type PresenceKind = "available" | "busy" | "dnd" | "brb" | "away" | "offline" | "unknown";
export type PresenceHue = "available" | "busy" | "away" | "offline";

export function presenceKind(availability?: string | null): PresenceKind {
  const name = (availability ?? "").toLowerCase();
  if (name.startsWith("available")) return "available";
  if (name.startsWith("busy")) return "busy";
  if (name.startsWith("donotdisturb")) return "dnd";
  if (name.startsWith("berightback")) return "brb";
  if (name.startsWith("away")) return "away";
  if (name.startsWith("offline")) return "offline";
  return "unknown";
}
export function presenceHue(availability?: string | null): PresenceHue {
  const kind = presenceKind(availability);
  if (kind === "dnd") return "busy";
  if (kind === "brb") return "away";
  if (kind === "unknown") return "offline";
  return kind;
}

const KIND_LABELS: Record<PresenceKind, string> = {
  available: "Available", busy: "Busy", dnd: "Do not disturb", brb: "Be right back", away: "Away", offline: "Offline", unknown: "Status unknown",
};
/** "InAConferenceCall" becomes "in a conference call" */
function humanize(value: string) {
  return value.replace(/[A-Z]/g, " $&").trim().toLowerCase();
}
export function presenceHeadline(availability?: string | null) { return KIND_LABELS[presenceKind(availability)]; }
export function presenceLabel(availability?: string | null, activity?: string | null) {
  if (!availability) return KIND_LABELS.unknown;
  const exact = PRESENCE_OPTIONS.find((option) => option.availability === availability && option.activity === activity);
  if (exact) return exact.label;
  const headline = presenceHeadline(availability);
  return activity && activity !== availability ? `${headline}, ${humanize(activity)}` : headline;
}

function parseDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
export function formatTime(value: string | null | undefined, zone?: string) {
  return parseDate(value)?.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: validZone(zone) }) ?? "unknown";
}
export function formatDateTime(value?: string | null, zone?: string) {
  if (!value) return "Never";
  return parseDate(value)?.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: validZone(zone) }) ?? "Invalid date";
}
/** A time today, or a date and time on any other day. */
export function formatMoment(value: string | null | undefined, now: Date, zone?: string) {
  const date = parseDate(value);
  if (!date) return "never";
  return localDate(date, zone) === localDate(now, zone) ? formatTime(value, zone) : formatDateTime(value, zone);
}
export function localDate(at: Date, zone?: string) {
  const { year, month, day } = zonedParts(at, zone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
export function minuteOfDay(at: Date, zone?: string) { const { hour, minute } = zonedParts(at, zone); return hour * 60 + minute; }
export function dateFromKey(key: string) { return new Date(`${key}T12:00:00`); }

/** Clock text for a minute of the day, in the viewer's locale. Wraps past midnight. */
export function formatMinute(minute: number) {
  const wrapped = ((Math.round(minute) % 1440) + 1440) % 1440;
  return new Date(2000, 0, 1, Math.floor(wrapped / 60), wrapped % 60).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
/** Clock text without AM/PM, for places where the time of day is already obvious. */
export function formatMinuteShort(minute: number) {
  const wrapped = ((Math.round(minute) % 1440) + 1440) % 1440;
  const parts = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" }).formatToParts(new Date(2000, 0, 1, Math.floor(wrapped / 60), wrapped % 60));
  return parts.filter((part) => part.type !== "dayPeriod").map((part) => part.value).join("").trim();
}
export function formatHour(hour: number) { return new Date(2000, 0, 1, hour % 24).toLocaleTimeString([], { hour: "numeric" }); }
export function parseClock(value: string) {
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
export function toClock(minute: number) {
  const wrapped = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}
export function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export function countdownTo(value: string | null | undefined, now: Date) {
  const date = parseDate(value);
  if (!date) return "";
  const seconds = Math.floor((date.getTime() - now.getTime()) / 1000);
  if (seconds <= 0) return "moments";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export function titleCase(value: string) { return value.charAt(0).toUpperCase() + value.slice(1); }

export const dayLabels: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
export const dayNames: Record<string, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const WEEK = Object.keys(dayLabels);

/** "Monday to Friday", "Every day", "Tuesday and Thursday" */
export function describeDays(days: string[]) {
  const picked = WEEK.filter((day) => days.includes(day));
  if (picked.length === 7) return "Every day";
  if (picked.length === 0) return "No days";
  const first = WEEK.indexOf(picked[0]);
  const consecutive = picked.every((day, i) => WEEK.indexOf(day) === first + i);
  if (consecutive && picked.length > 2) return `${dayNames[picked[0]]} to ${dayNames[picked[picked.length - 1]]}`;
  const names = picked.map((day) => (picked.length > 2 ? dayLabels[day] : dayNames[day]));
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface Segment { from: number; to: number; window: WindowInfo }

/**
 * What Teams will actually show across a day: overlapping windows flattened with
 * the scheduler's own rule (highest priority, then the later start).
 */
export function resolveDay(windows: WindowInfo[]): Segment[] {
  const edges = [...new Set(windows.flatMap((w) => [w.startMinutes, w.endMinutes]).map((m) => Math.min(Math.max(m, 0), 1440)))].sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let i = 1; i < edges.length; i++) {
    const [from, to] = [edges[i - 1], edges[i]];
    const winner = windows.filter((w) => w.startMinutes <= from && w.endMinutes > from).sort((a, b) => b.priority - a.priority || b.startMinutes - a.startMinutes)[0];
    if (!winner) continue;
    const last = segments[segments.length - 1];
    if (last && last.window.key === winner.key && last.to === from) last.to = to;
    else segments.push({ from, to, window: winner });
  }
  return segments;
}

/** The scheduler marks a change that waits for a busy user by adding this to the rule's name. */
const WAITING_SUFFIX = " (waiting until you're free)";
/** The name of the rule that is waiting, or null when nothing is being held back. */
export const waitingRule = (label?: string | null) => (label?.endsWith(WAITING_SUFFIX) ? label.slice(0, -WAITING_SUFFIX.length) : null);
