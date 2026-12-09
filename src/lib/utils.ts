import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)); }
export const PRESENCE_OPTIONS = [
  { label:"Available", availability:"Available", activity:"Available" },
  { label:"Busy", availability:"Busy", activity:"InACall" },
  { label:"Busy — conference call", availability:"Busy", activity:"InAConferenceCall" },
  { label:"Be right back", availability:"BeRightBack", activity:"BeRightBack" },
  { label:"Away", availability:"Away", activity:"Away" },
  { label:"Do not disturb", availability:"DoNotDisturb", activity:"Presenting" },
];
export const METHOD_PRESETS: Record<string,{fajr:number;isha:number;ishaInterval:number}> = {
  egypt:{fajr:19.5,isha:17.5,ishaInterval:0}, mwl:{fajr:18,isha:17,ishaInterval:0}, isna:{fajr:15,isha:15,ishaInterval:0}, makkah:{fajr:18.5,isha:17.5,ishaInterval:90}, karachi:{fajr:18,isha:18,ishaInterval:0},
};
export function presenceIndex(availability:string, activity:string) { const i=PRESENCE_OPTIONS.findIndex(o=>o.availability===availability&&o.activity===activity); return i>=0?i:0; }
export function presencePair(index:string|number) { return PRESENCE_OPTIONS[Number(index)] ?? PRESENCE_OPTIONS[0]; }
export function presenceLabel(availability?:string|null, activity?:string|null) { if(!availability) return "Unknown"; const exact=PRESENCE_OPTIONS.find(o=>o.availability===availability&&o.activity===activity); if(exact) return exact.label; if(availability==="DoNotDisturb") return "Do not disturb"; return activity&&activity!==availability?`${availability} / ${activity}`:availability; }
export function presenceTone(availability?:string|null) { const n=(availability??"").toLowerCase(); if(n.includes("available")) return "text-emerald-400 bg-emerald-400"; if(n.includes("donotdisturb")||n.includes("busy")) return "text-red-400 bg-red-400"; if(n.includes("berightback")||n.includes("away")) return "text-amber-400 bg-amber-400"; if(n.includes("offline")) return "text-zinc-400 bg-zinc-400"; return "text-zinc-500 bg-zinc-500"; }
export function formatDateTime(value?:string|null) { if(!value) return "Never"; const d=new Date(value); if(Number.isNaN(d.getTime())) return "Invalid date"; return d.toLocaleString([], {weekday:"short",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}); }
export function formatCompactDateTime(value?:string|null) { if(!value) return "Never"; const d=new Date(value); if(Number.isNaN(d.getTime())) return "Invalid"; const today=new Date(); const sameDay=d.toDateString()===today.toDateString(); return `${sameDay?"Today":d.toLocaleDateString([], {month:"short",day:"numeric"})}, ${d.toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})}`; }
export function formatTimeRange(start:string,end:string) { const s=new Date(start), e=new Date(end); return `${s.toLocaleDateString([], {weekday:"short",month:"short",day:"numeric"})}, ${s.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})} → ${e.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}`; }
export function countdownTo(value?:string|null, now=new Date()) { if(!value) return "—"; const ms=new Date(value).getTime()-now.getTime(); if(ms<=0) return "now"; const m=Math.floor(ms/60000), h=Math.floor(m/60); return h>0?`${h}h ${String(m%60).padStart(2,"0")}m`:`${m}m ${String(Math.floor((ms%60000)/1000)).padStart(2,"0")}s`; }
export function titleCase(value:string) { return value.charAt(0).toUpperCase()+value.slice(1); }
export const dayLabels: Record<string,string> = { mon:"Mon", tue:"Tue", wed:"Wed", thu:"Thu", fri:"Fri", sat:"Sat", sun:"Sun" };
