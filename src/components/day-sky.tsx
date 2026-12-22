import * as React from "react";
import type { PrayerTimeInfo } from "../lib/types";
import { altitudeAt, skyAt, skyStyle, type SunDay } from "../lib/sun";
import { cn, formatHour, formatMinute, formatMinuteShort, parseClock, presenceHue, presenceLabel, type Segment } from "../lib/utils";
import { HUE_BG, PresenceGlyph } from "./presence";

// Vertical layout of the chart, in pixels from its top edge.
const HORIZON = 112;
const DIP = 20;
const MARKS = HORIZON + DIP + 8;
const STRIP = MARKS + 34;
const STRIP_HEIGHT = 34;
const CHART_HEIGHT = STRIP + STRIP_HEIGHT + 34;
const GROUND = CHART_HEIGHT - HORIZON;
/** Rough width of a strip label in pixels: 12px condensed Archivo plus padding. */
const labelWidth = (label: string) => label.length * 6 + 20;

/** Pixel height of an altitude: true to season above the horizon, a shallow dip below it. */
function heightScale(peak: number) {
  const pixelsPerDegree = ((HORIZON - 18) * (0.6 + 0.4 * Math.max(0, peak) / 90)) / Math.max(peak, 12);
  return (altitude: number) => HORIZON - (altitude >= 0 ? altitude * pixelsPerDegree : -DIP * (1 - Math.exp((altitude * pixelsPerDegree) / DIP)));
}

const STARS = Array.from({ length: 54 }, (_, i) => {
  const wave = (seed: number) => { const x = Math.sin((i + 1) * seed) * 43758.5453; return x - Math.floor(x); };
  return { x: wave(12.9898) * 100, y: wave(78.233) * 96, r: 0.5 + wave(39.425) * 0.9, dim: 0.35 + wave(93.989) * 0.65 };
}).filter((star) => star.x > 52 || star.y > 72); // Clear sky behind the headline.

export function Stars({ opacity, ground = 0 }: { opacity: number; ground?: number }) {
  if (opacity <= 0) return null;
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-x-0 top-0 w-full transition-opacity duration-500" style={{ opacity, height: `calc(100% - ${ground}px)` }}>
      {STARS.map((star, i) => <circle key={i} cx={`${star.x}%`} cy={`${star.y}%`} r={star.r} fill="#fff" fillOpacity={star.dim} />)}
    </svg>
  );
}

const percent = (minute: number) => `${(minute / 1440) * 100}%`;

export function DaySky({ sun, nowMinute, segments, prayers, outsideLabel, children }: {
  sun: SunDay;
  nowMinute: number;
  segments: Segment[];
  /** Prayer times to mark on the sun's path; empty when prayer automation is off. */
  prayers: PrayerTimeInfo[];
  /** What Teams shows when no window is active. */
  outsideLabel: string;
  children: React.ReactNode;
}) {
  const [scrub, setScrub] = React.useState<number | null>(null);
  const track = React.useRef<HTMLDivElement>(null);
  const [trackWidth, setTrackWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    if (!track.current) return;
    const observer = new ResizeObserver(([entry]) => setTrackWidth(entry.contentRect.width));
    observer.observe(track.current);
    return () => observer.disconnect();
  }, []);
  const minute = scrub ?? nowMinute;
  const altitude = altitudeAt(sun, minute);
  const sky = skyAt(altitude);
  const y = React.useMemo(() => heightScale(sun.peak), [sun]);
  const path = React.useMemo(() => sun.samples.map((sample, i) => `${i ? "L" : "M"}${i * 5} ${y(sample).toFixed(2)}`).join(""), [sun, y]);

  function follow(event: React.PointerEvent) {
    const box = track.current?.getBoundingClientRect();
    if (!box) return;
    const ratio = (event.clientX - box.left) / box.width;
    setScrub(ratio < 0 || ratio > 1 ? null : Math.min(1435, Math.round((ratio * 1440) / 5) * 5));
  }

  const hovered = scrub === null ? null : segments.find((segment) => segment.from <= scrub && segment.to > scrub);
  const summary = segments.length
    ? segments.map((s) => `${presenceLabel(s.window.availability, s.window.activity)} from ${formatMinute(s.from)} to ${formatMinute(s.to)} for ${s.window.label}`).join("; ")
    : "Nothing scheduled";

  return (
    // The nested `dark` class pins night-theme tokens here: the sky always carries light text.
    <section className="sky dark relative isolate overflow-hidden text-white" data-scrubbing={scrub !== null} style={{ ...skyStyle(sky), "--ground": `${GROUND}px` } as React.CSSProperties}>
      <Stars opacity={sky.stars} ground={GROUND} />
      <div className="sky-ground absolute inset-x-0 bottom-0" style={{ height: GROUND }} />
      <div className="relative">{children}</div>

      <div role="img" aria-label={`Today's schedule. ${summary}.`} className="relative cursor-crosshair touch-none" style={{ height: CHART_HEIGHT }} onPointerMove={follow} onPointerDown={follow} onPointerLeave={() => setScrub(null)}>
        <div className="absolute inset-x-0 h-px bg-white/35" style={{ top: HORIZON }} />
        <div className="frame h-full">
          <div ref={track} className="relative h-full">
            <svg viewBox={`0 0 1440 ${CHART_HEIGHT}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
              <defs>
                <clipPath id="sky-above"><rect x="0" y="-20" width="1440" height={HORIZON + 20} /></clipPath>
                <clipPath id="sky-below"><rect x="0" y={HORIZON} width="1440" height="60" /></clipPath>
              </defs>
              <path d={path} clipPath="url(#sky-above)" className="fill-none stroke-white [stroke-width:1.75] [vector-effect:non-scaling-stroke]" />
              <path d={path} clipPath="url(#sky-below)" className="fill-none stroke-white/30 [stroke-dasharray:3_4] [stroke-width:1.5] [vector-effect:non-scaling-stroke]" />
            </svg>

            {prayers.map((prayer) => {
              const at = parseClock(prayer.localTime);
              if (at === null) return null;
              const top = y(altitudeAt(sun, at));
              const near = scrub !== null && Math.abs(scrub - at) <= 12; // The sun is passing over it.
              return (
                <React.Fragment key={prayer.prayer}>
                  <span className="absolute w-px -translate-x-1/2 bg-white/25" style={{ left: percent(at), top, height: Math.max(0, MARKS - top - 2) }} />
                  <span className={cn("absolute size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-white transition-transform duration-300 ease-spring", near && "scale-[1.7]", prayer.enabled ? "bg-white" : "bg-night")} style={{ left: percent(at), top }} />
                  <span className={cn("type-narrow absolute -translate-x-1/2 text-center text-2xs leading-[13px]", prayer.prayer === "sunrise" && "hidden wide:block")} style={{ left: percent(at), top: MARKS }}>
                    <span className="block font-semibold">{prayer.displayName}</span>
                    <span className="block whitespace-nowrap tabular-nums text-white/80">{formatMinuteShort(at)}</span>
                  </span>
                </React.Fragment>
              );
            })}

            <div className="absolute inset-x-0 overflow-hidden rounded-md bg-white/10" style={{ top: STRIP, height: STRIP_HEIGHT }}>
              {segments.map(({ from, to, window }) => (
                <div key={`${window.key}-${from}`} className={cn("absolute inset-y-0 border-r border-night/70 transition-opacity duration-200", hovered && hovered.from !== from && "opacity-45", HUE_BG[presenceHue(window.availability)])} style={{ left: percent(from), width: percent(to - from) }} />
              ))}
              <div className="absolute inset-y-0 left-0 bg-night/60" style={{ width: percent(nowMinute) }} />
              {segments.map(({ from, to, window }) => {
                // Label what is left of a running window, or all of a finished one.
                const past = to <= nowMinute;
                const start = past ? from : Math.max(from, nowMinute);
                if (((to - start) / 1440) * trackWidth < labelWidth(window.label)) return null;
                return <span key={`${window.key}-${from}`} className={cn("type-narrow absolute inset-y-0 flex items-center whitespace-nowrap px-2.5 text-xs font-semibold", past ? "text-white/85" : "text-night")} style={{ left: percent(start) }}>{window.label}</span>;
              })}
            </div>

            {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((hour) => (
              <span
                key={hour}
                className={cn("type-narrow absolute whitespace-nowrap text-2xs tabular-nums text-white/75 transition-opacity", hour === 0 ? "" : hour === 24 ? "-translate-x-full" : "-translate-x-1/2")}
                style={{ left: percent(hour * 60), top: STRIP + STRIP_HEIGHT + 7, opacity: Math.abs(hour * 60 - nowMinute) < 100 ? 0 : 1 }}
              >
                {formatHour(hour)}
              </span>
            ))}

            <div className="absolute w-px -translate-x-1/2 bg-white" style={{ left: percent(nowMinute), top: STRIP - 5, height: STRIP_HEIGHT + 10 }} />
            <span className="absolute whitespace-nowrap text-2xs font-bold tabular-nums" style={{ left: percent(nowMinute), top: STRIP + STRIP_HEIGHT + 7, transform: `translateX(-${(nowMinute / 1440) * 100}%)` }}>{formatMinute(nowMinute)}</span>

            <div
              data-below={altitude < -0.8}
              className="sun-body absolute -ml-[11px] -mt-[11px] size-[22px] rounded-full transition-[left,top,background,box-shadow] ease-out"
              style={{ left: percent(minute), top: y(altitude), transitionDuration: scrub === null ? ".45s" : ".09s" }}
            />

            {scrub !== null && (
              <>
                <div className="pointer-events-none absolute w-px -translate-x-1/2 bg-white/70" style={{ left: percent(scrub), top: y(altitude) + 12, height: STRIP + STRIP_HEIGHT - y(altitude) - 12 }} />
                <div className="pointer-events-none absolute z-10 flex h-8 items-center gap-2 whitespace-nowrap rounded-md bg-night px-3 text-xs text-white shadow-[var(--lift)]" style={{ left: percent(scrub), top: MARKS - 4, transform: `translateX(-${(scrub / 1440) * 100}%)` }}>
                  <span className="font-semibold tabular-nums">{formatMinute(scrub)}</span>
                  {hovered && <PresenceGlyph availability={hovered.window.availability} className="size-3.5" />}
                  <span className="text-white/85">{hovered ? `${presenceLabel(hovered.window.availability, hovered.window.activity)}, ${hovered.window.label}` : outsideLabel}</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
