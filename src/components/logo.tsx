import * as React from "react";
import { cn } from "../lib/utils";

/** The app mark, drawn live so its sun can set and rise again on hover. Artwork: artwork/icon.svg. */
export function Logo({ className }: { className?: string }) {
  const id = React.useId();
  return (
    <svg viewBox="64 64 896 896" aria-hidden className={cn("logo shrink-0", className)}>
      <defs>
        <clipPath id={`${id}shape`}><rect x="64" y="64" width="896" height="896" rx="216" /></clipPath>
        <clipPath id={`${id}air`}><rect x="0" y="0" width="1024" height="776" /></clipPath>
        <linearGradient id={`${id}sky`} x1="0" y1="64" x2="0" y2="776" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#0a0b10" /><stop offset=".42" stopColor="#15131f" /><stop offset=".7" stopColor="#4a3145" /><stop offset=".88" stopColor="#a3624f" /><stop offset="1" stopColor="#f0a06a" />
        </linearGradient>
        <radialGradient id={`${id}glow`}><stop offset="0" stopColor="#ffe2a0" stopOpacity=".55" /><stop offset=".45" stopColor="#ffe2a0" stopOpacity=".18" /><stop offset="1" stopColor="#ffe2a0" stopOpacity="0" /></radialGradient>
        <radialGradient id={`${id}sun`}><stop offset=".4" stopColor="#fffdf2" /><stop offset=".78" stopColor="#ffecb3" /><stop offset="1" stopColor="#ffd772" /></radialGradient>
      </defs>
      <g clipPath={`url(#${id}shape)`}>
        <path d="M0 0H1024V1024H0Z" fill="#08090d" />
        <g clipPath={`url(#${id}air)`}>
          <path d="M0 0H1024V776H0Z" fill={`url(#${id}sky)`} />
          <g className="logo-sun">
            <circle cx="512" cy="348" r="360" fill={`url(#${id}glow)`} />
            <circle cx="512" cy="348" r="158" fill={`url(#${id}sun)`} />
          </g>
          <path d="M236 816V776C236 640 352 580 512 580S788 640 788 776V816" fill="none" stroke="#fff" strokeWidth="66" />
        </g>
        <path d="M0 776H1024" stroke="#fff" strokeOpacity=".55" strokeWidth="14" />
      </g>
      <rect x="70" y="70" width="884" height="884" rx="210" fill="none" stroke="#fff" strokeOpacity=".18" strokeWidth="14" />
    </svg>
  );
}
