// Offline solar geometry for the day view: where the sun is, and what colour
// that makes the sky. The backend stays the authority on prayer times; this
// only has to be accurate enough to draw.

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;

/** Solar altitude in degrees at an instant, for a point on Earth. */
export function sunAltitude(epochMs: number, latitude: number, longitude: number): number {
  const d = epochMs / DAY_MS + 2440587.5 - 2451545;
  const g = (357.529 + 0.98560028 * d) * RAD;
  const q = 280.459 + 0.98564736 * d;
  const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const declination = Math.asin(Math.sin(e) * Math.sin(l));
  const rightAscension = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)) / RAD;
  const siderealDegrees = (18.697374558 + 24.06570982441908 * d) * 15;
  const hourAngle = (siderealDegrees + longitude - rightAscension) * RAD;
  const lat = latitude * RAD;
  return Math.asin(Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle)) / RAD;
}

export interface SunDay {
  /** Altitude at every fifth minute of the local day, 0..1440 inclusive. */
  samples: number[];
  peak: number;
  sunrise: number | null;
  sunset: number | null;
}

/** Altitude curve for a local calendar day (YYYY-MM-DD) in the given zone. */
export function sunDay(date: string, zone: string | undefined, latitude: number, longitude: number): SunDay {
  const noonUtc = Date.parse(`${date}T12:00:00Z`);
  const offset = zoneOffsetMinutes(new Date(noonUtc), zone);
  const midnight = noonUtc - 720 * 60_000 - offset * 60_000;
  const samples: number[] = [];
  for (let minute = 0; minute <= 1440; minute += 5) samples.push(sunAltitude(midnight + minute * 60_000, latitude, longitude));
  let sunrise: number | null = null;
  let sunset: number | null = null;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1] + 0.833;
    const b = samples[i] + 0.833;
    if (a < 0 && b >= 0) sunrise = (i - 1 + a / (a - b)) * 5;
    if (a >= 0 && b < 0) sunset = (i - 1 + a / (a - b)) * 5;
  }
  return { samples, peak: Math.max(...samples), sunrise, sunset };
}

export function altitudeAt(day: SunDay, minute: number): number {
  const position = Math.min(Math.max(minute, 0), 1440) / 5;
  const index = Math.min(Math.floor(position), day.samples.length - 2);
  return day.samples[index] + (day.samples[index + 1] - day.samples[index]) * (position - index);
}

/** Minutes east of UTC. Unknown zones (e.g. half-typed settings) fall back to the system zone. */
export function zoneOffsetMinutes(at: Date, zone: string | undefined): number {
  const local = zonedParts(at, zone);
  return Math.round((Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute) - at.getTime()) / 60_000);
}

export interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number }

export function zonedParts(at: Date, zone: string | undefined): ZonedParts {
  const format = new Intl.DateTimeFormat("en-US", { timeZone: validZone(zone), hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const parts = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute };
}

const knownZones = new Map<string, boolean>();
export function validZone(zone: string | undefined | null): string | undefined {
  if (!zone) return undefined;
  let known = knownZones.get(zone);
  if (known === undefined) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); known = true; } catch { known = false; }
    knownZones.set(zone, known);
  }
  return known ? zone : undefined;
}

type Rgb = [number, number, number];
const hex = (value: string): Rgb => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as Rgb;

// Sky colours keyed by solar altitude. Top and middle stay deep enough to carry
// white text at every hour; the warmth of twilight sits on the horizon.
const SKY: Array<{ altitude: number; colors: [Rgb, Rgb, Rgb] }> = ([
  [-18, "#0c1238", "#141c4f", "#232c69"],
  [-10, "#111a4b", "#222a6b", "#4a4789"],
  [-5, "#1a2862", "#40407f", "#b0688c"],
  [-0.8, "#24407f", "#6a558b", "#f0946f"],
  [5, "#24549c", "#4a6ba6", "#f3bd86"],
  [9, "#205aa6", "#3b6cb4", "#d5dbe0"],
  [14, "#1d56aa", "#2f6dbf", "#93bfe6"],
  [40, "#1a52a8", "#2a6cc4", "#74ade8"],
] as Array<[number, string, string, string]>).map(([altitude, top, mid, low]) => ({ altitude, colors: [hex(top), hex(mid), hex(low)] }));

export interface SkyColors { top: string; mid: string; low: string; stars: number; dim: number }

export function skyAt(altitude: number): SkyColors {
  let upper = SKY.findIndex((stop) => stop.altitude >= altitude);
  if (upper < 0) upper = SKY.length - 1;
  const lower = Math.max(0, upper - 1);
  const span = SKY[upper].altitude - SKY[lower].altitude;
  const t = span ? Math.min(1, Math.max(0, (altitude - SKY[lower].altitude) / span)) : 0;
  const [top, mid, low] = [0, 1, 2].map((band) => {
    const from = SKY[lower].colors[band];
    const to = SKY[upper].colors[band];
    return `rgb(${from.map((channel, i) => Math.round(channel + (to[i] - channel) * t)).join(" ")})`;
  });
  return {
    top, mid, low,
    stars: Math.min(1, Math.max(0, (-altitude - 6) / 9)),
    // How far the night theme darkens the horizon: strongly at noon, less at dusk.
    dim: 0.42 + 0.24 * Math.min(1, Math.max(0, altitude / 15)),
  };
}

export function skyStyle(colors: SkyColors): Record<string, string> {
  return { "--sky-top": colors.top, "--sky-mid": colors.mid, "--sky-low": colors.low, "--sky-dim": String(colors.dim) };
}
