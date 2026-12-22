import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AppSettings, Dashboard, DayPreview, WindowInfo } from "./types";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const now = Date.now();
const iso = (ms:number)=>new Date(now+ms).toISOString();
const demoSettings:AppSettings = {schemaVersion:1,presenceBackend:"graph",clientId:null,tenantId:"organizations",schedulerEnabled:true,timeZone:"Africa/Cairo",refreshSeconds:240,outsideScheduleAction:"clear",outsideAvailability:"Away",outsideActivity:"Away",fixedRules:[{id:"demo-work",enabled:true,name:"Work hours",days:["mon","tue","wed","thu","fri"],date:null,startTime:"09:00",durationMinutes:480,availability:"Available",activity:"Available",statusMessage:"Working — back around {end}",priority:50}],prayer:{enabled:true,latitude:30.0444,longitude:31.2357,timeZone:"Africa/Cairo",method:"egypt",fajrAngle:19.5,ishaAngle:17.5,ishaIntervalMinutes:0,maghribOffsetMinutes:0,asrShadowFactor:1,highLatitudeRule:"middleOfNight",dhuhrAdjustmentMinutes:0,prayers:["fajr","sunrise","dhuhr","asr","maghrib","isha"].map((prayer,i)=>({prayer,enabled:prayer!=="sunrise",offsetMinutes:0,durationMinutes:[20,15,30,25,25,30][i],availability:"DoNotDisturb",activity:"Presenting",statusMessage:"{prayer} prayer — back around {end}",priority:80}))},onboardingCompleted:true, showMessageWhenMessaged:true};
const demoDashboard:Dashboard = {auth:{signedIn:true,userLabel:"Tarek",expiresAt:iso(7200000),scope:null,clientId:"builtin",tenantId:"organizations",usesBuiltinClient:true,pendingDeviceLogin:false},scheduler:{enabled:true,running:true,lastTickAt:new Date(now-45000).toISOString(),activeLabel:"Work hours",activeUntil:iso(10200000),activeAvailability:"Available",activeActivity:"Available",lastWriteAt:new Date(now-120000).toISOString(),lastError:null,lastErrorAt:null,totalWrites:18,lastEvent:"Applied Work hours",manualOverrideUntil:null,pausedUntil:null,consecutiveFailures:0,nextWindows:[{key:"prayer:dhuhr:demo",label:"Dhuhr prayer",kind:"prayer",start:iso(3600000),end:iso(5400000),availability:"DoNotDisturb",activity:"Presenting",statusMessage:null,priority:80,ruleId:null,prayer:"dhuhr",startMinutes:718,endMinutes:748},{key:"fixed:demo-work:demo",label:"Work hours",kind:"fixed",start:iso(7200000),end:iso(14400000),availability:"Available",activity:"Available",statusMessage:null,priority:50,ruleId:"demo-work",prayer:null,startMinutes:540,endMinutes:1020}]},presence:{availability:"Available",activity:"Available",statusMessage:{message:{content:"Working — back around 5:00 PM",contentType:"text"}}},profile:{displayName:"Tarek",userPrincipalName:"tarek@example.com"},presenceError:null,prayerTimesToday:["fajr","sunrise","dhuhr","asr","maghrib","isha"].map((prayer,i)=>({prayer,displayName:prayer[0].toUpperCase()+prayer.slice(1),time:iso(i*3600000),localTime:["05:08","06:32","11:58","15:12","17:29","18:51"][i],enabled:prayer!=="sunrise",offsetMinutes:0,durationMinutes:25})),prayerError:null};

const dayKeys = ["sun","mon","tue","wed","thu","fri","sat"];
const demoPrayerTimes:Record<string,string> = {fajr:"05:08",sunrise:"06:32",dhuhr:"11:58",asr:"15:12",maghrib:"17:29",isha:"18:51"};
function demoPreview():DayPreview[] {
  const out:DayPreview[]=[];
  for(let i=0;i<7;i++){
    const day=new Date(now+i*86400000);
    const dateStr=`${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,"0")}-${String(day.getDate()).padStart(2,"0")}`;
    const windows:WindowInfo[]=[];
    const dayKey=dayKeys[day.getDay()];
    for(const rule of demoSettings.fixedRules){
      if(!rule.enabled)continue;
      if(rule.date?rule.date!==dateStr:!rule.days.includes(dayKey))continue;
      const [h,m]=rule.startTime.split(":").map(Number);
      const start=new Date(day);start.setHours(h,m,0,0);
      const end=new Date(start.getTime()+rule.durationMinutes*60000);
      windows.push({key:`fixed:${rule.id}:${dateStr}`,label:rule.name,kind:"fixed",start:start.toISOString(),end:end.toISOString(),availability:rule.availability,activity:rule.activity,statusMessage:rule.statusMessage,priority:rule.priority,ruleId:rule.id,prayer:null,startMinutes:h*60+m,endMinutes:h*60+m+rule.durationMinutes});
    }
    if(demoSettings.prayer.enabled)for(const p of demoSettings.prayer.prayers){
      if(!p.enabled)continue;
      const t=demoPrayerTimes[p.prayer];
      if(!t)continue;
      const [h,m]=t.split(":").map(Number);
      const start=new Date(day);start.setHours(h,m+p.offsetMinutes,0,0);
      const end=new Date(start.getTime()+p.durationMinutes*60000);
      const sm=start.getHours()*60+start.getMinutes();
      windows.push({key:`prayer:${p.prayer}:${dateStr}`,label:`${p.prayer[0].toUpperCase()+p.prayer.slice(1)} prayer`,kind:"prayer",start:start.toISOString(),end:end.toISOString(),availability:p.availability,activity:p.activity,statusMessage:p.statusMessage,priority:p.priority,ruleId:null,prayer:p.prayer,startMinutes:sm,endMinutes:sm+p.durationMinutes});
    }
    windows.sort((a,b)=>a.startMinutes-b.startMinutes);
    out.push({date:dateStr,windows});
  }
  return out;
}

export async function apiInvoke<T>(command:string,args?:Record<string,unknown>):Promise<T> {
  if(inTauri) return invoke<T>(command,args);
  await new Promise(resolve=>setTimeout(resolve,80));
  if(command==="get_settings") return structuredClone(demoSettings) as T;
  if(command==="get_dashboard") return structuredClone(demoDashboard) as T;
  if(command==="save_settings") return structuredClone((args?.settings ?? demoSettings)) as T;
  if(command==="get_launch_at_login"||command==="set_launch_at_login") return true as T;
  if(command==="refresh_presence") return structuredClone(demoDashboard.presence) as T;
  if(command==="preview_prayer_times") return structuredClone(demoDashboard.prayerTimesToday) as T;
  if(command==="pause_automation") { demoDashboard.scheduler.pausedUntil=iso(3600000); return {paused:true,pausedUntil:demoDashboard.scheduler.pausedUntil} as T; }
  if(command==="resume_automation") { demoDashboard.scheduler.pausedUntil=null; return {paused:false} as T; }
  if(command==="get_schedule_preview") return demoPreview() as T;
  if(command==="apply_presence_now") return {applied:true,until:iso(1800000)} as T;
  if(command==="check_updates") return {status:"up-to-date",version:null,message:null} as T;
  if(command==="get_rollback_options") return {versions:[{version:"0.2.6",publishedAt:iso(-86400000)},{version:"0.2.5",publishedAt:iso(-172800000)}],heldVersion:null} as T;
  if(command==="roll_back") return {status:"error",version:null,message:"Not available in the demo"} as T;
  return null as T;
}
export async function getAppVersion():Promise<string> { if(inTauri) return getVersion(); return "dev"; }
export function listenEvent<T>(event:string,handler:(event:{payload:T})=>void):Promise<()=>void> {
  if(inTauri) return listen<T>(event,handler);
  if(event==="update-countdown") handler({payload:{version:"0.2.7",secondsLeft:42} as T});
  return Promise.resolve(()=>undefined);
}
export async function openExternal(url:string) { if(inTauri) await openUrl(url); else window.open(url,"_blank","noopener"); }
