"use client";

import Link from "next/link";
import { HousekeepingTopTabs } from "./housekeeping-top-tabs";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { AppShell } from "../dashboard/app-shell";
import { useI18n } from "../i18n/i18n-provider";
import { useToast } from "../ui/toast-provider";
import { BrandLoader } from "../ui/brand-loader";
import { housekeepingMessages, housekeepingRefreshMessages, requestMessages, type HousekeepingMessages } from "../../lib/i18n/dictionaries";
import { categories, extraJobs, rooms, type RoomStatus } from "../../lib/housekeeping/preview-data";
import { housekeeperRoomStatuses, isHousekeeperRoomStatus } from "../../lib/housekeeping/room-access-policy";
import { noServiceAfterSave } from "../../lib/housekeeping/room-flags";
import { isOffline, offlineSaveMessage } from "../../lib/pwa/offline";

export type HousekeepingView = "board"|"schedule"|"report"|"settings"|"category-form"|"room-form"|"extra-form"|"room-detail";
const card="overflow-hidden rounded-[10px] border border-[var(--qf-border)] bg-white shadow-[var(--qf-shadow)]";
const button="inline-flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-[7px] border px-3 text-[12px] font-semibold transition hover:border-[var(--qf-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--qf-accent)]";
const statusColor:Record<RoomStatus,string>={dirty:"#dc2626",cleaning:"#d97706",clean:"#16a34a",inspected:"#2563eb",unassigned:"#ca8a04",inspectionInProgress:"#60a5fa",noCleaningDesired:"#000000"};
const roomTileStyle:Record<RoomStatus,{background:string;color:string;borderColor:string}>={dirty:{background:"#FEE2E2",color:"#DC2626",borderColor:"#FECACA"},cleaning:{background:"#FEF3C7",color:"#D97706",borderColor:"#FDE68A"},clean:{background:"#DCFCE7",color:"#16A34A",borderColor:"#BBF7D0"},inspected:{background:"#DBEAFE",color:"#2563EB",borderColor:"#BFDBFE"},unassigned:{background:"#FEF3C7",color:"#CA8A04",borderColor:"#FDE68A"},inspectionInProgress:{background:"#E0F2FE",color:"#0284C7",borderColor:"#BAE6FD"},noCleaningDesired:{background:"#F1F5F9",color:"#475569",borderColor:"#CBD5E1"}};
const roomStatuses:RoomStatus[]=["dirty","cleaning","clean","inspected","inspectionInProgress","noCleaningDesired"];

function cleaningLabel(t: HousekeepingMessages, type: string) {
  if (type === "REGULAR") return t.cleaningRegular;
  if (type === "EXPRESS") return t.cleaningExpress;
  if (type === "DEPARTURE") return t.cleaningDeparture;
  if (type === "NONE") return t.cleaningNone;
  return type;
}

function stayStatusLabel(t: HousekeepingMessages, status: string | null) {
  const key = (status || "").toLowerCase();
  if (key === "occupied") return t.statusOccupied;
  if (key === "reserved" || key === "roomfixed") return t.statusReserved;
  if (key === "departed") return t.statusDeparted;
  if (key === "cancelled" || key === "canceled") return t.statusCancelled;
  return status || "—";
}

export function HousekeepingUI({view,roomId=""}:{view:HousekeepingView;roomId?:string}){
  const {locale}=useI18n(); const t=housekeepingMessages[locale];
  const [canAdmin,setCanAdmin]=useState(false);
  const [canHousekeeper,setCanHousekeeper]=useState(false);
  useEffect(()=>{fetch("/api/me").then(async response=>{if(!response.ok)return;const user=await response.json() as {role?:string;allowed_modules?:string[]};const modules=user.allowed_modules??[];setCanAdmin(user.role==="ADMIN"||modules.includes("housekeeping"));setCanHousekeeper(user.role==="ADMIN"||modules.includes("housekeeper"))}).catch(()=>undefined)},[]);
  return <AppShell activeItem="housekeeping" pageTitle={t.housekeeping}><main className="qf-housekeeping w-full p-4 pb-24 sm:p-5 lg:px-7 lg:py-6">
    {view==="category-form"||view==="room-form"||view==="extra-form"||view==="room-detail"?<Back label={t.back}/>:<HousekeepingTopTabs active={view} t={t} canAdmin={canAdmin}/>}
    {view==="board"?<Board t={t} canAdmin={canAdmin} canHousekeeper={canHousekeeper}/>:null}{view==="schedule"?<Schedule t={t}/>:null}{view==="report"?<Report t={t}/>:null}{view==="settings"?<Settings t={t}/>:null}
    {view==="category-form"?<CategoryForm t={t}/>:null}{view==="room-form"?<RoomForm t={t}/>:null}{view==="extra-form"?<ExtraForm t={t}/>:null}{view==="room-detail"?<RoomDetail t={t} id={roomId}/>:null}
  </main></AppShell>;
}

type T=(typeof housekeepingMessages)["en"];
type BoardRoom={id:string;number:string;assignedUserName:string|null;status:RoomStatus;isExpress:boolean;isUrgent?:boolean;linenChange:boolean;breakfastInRoom:boolean;doNotDisturb:boolean;noService:boolean;arrival:boolean;departure:boolean;carriedOver?:boolean;checkedIn:boolean;checkedOut:boolean;fromRooms:string[];toRooms:string[];hasReservationNote:boolean;arrivalGuestNames:string[];departureGuestNames:string[]};
type BoardData={date:string;today:string;timeZone:string;coverageGaps:Array<{id:string;name:string;rooms:string[]}>;floors:Array<{id:string;code:string;name:string;rooms:BoardRoom[]}>};
type ExtraComment={id:string;text:string;author:string;createdAt:string};
type ExtraJobToday={assignmentId:string;description:string;minutes:number;completed:boolean;comments:ExtraComment[];employeeId:string;employeeName:string};
type ExtraJobsData={date:string;today?:string;mutable?:boolean;canAdmin:boolean;canHousekeeper:boolean;all:ExtraJobToday[];mine:ExtraJobToday[]};
type ReportExtra={id:string;description:string;minutes:number;employeeName:string;comments:ExtraComment[];completedAt:string|null};
type ReportRoom={id:string;number:string;cleaningType:string;minutes:number;employeeName:string|null;completedAt:string|null};
type ReportData={today:string;date:string;availableDates:string[];extrasCompleted:ReportExtra[];extrasMissing:ReportExtra[];roomsClean:ReportRoom[];roomsMissing:ReportRoom[]};
type ScheduleData={date:string;timeZone:string;employees:Array<{id:string;name:string;role:string;capacityMinutes:number;assignedMinutes:number;completedMinutes:number;roomIds:string[];extraJobIds:string[]}>;floors:Array<{id:string;code:string;name:string;rooms:Array<{id:string;number:string;plannedMinutes:number;carriedOver?:boolean;arrival?:boolean;assignedToId:string|null}>}>;extras:Array<{id:string;description:string;minutes:number;assignedToIds:string[]}>};
type ChecklistItem={index:number;label:string;checked:boolean};
type RoomDetailData={canAdmin:boolean;guestCleaningPreference:string;isUrgent:boolean;id:string;number:string;name:string|null;category:string|null;floor:string|null;status:RoomStatus;breakfastInRoom:boolean;doNotDisturb:boolean;noService:boolean;isExpress:boolean;lastCleanedAt:string|null;lastInspectedAt:string|null;isArrivalToday:boolean;roomChecks:ChecklistItem[];arrivalChecks:ChecklistItem[];cleaners:Array<{id:string;name:string}>;assignedCleanerId:string|null;assignedCleanerName:string|null;departureReservation?:RoomDetailData["reservation"];reservation:null|{arrival:string;departure:string;days:number;sourceStatus:string|null;adults:number|null;children:number|null;childK1:number|null;childK2:number|null;childK3:number|null;bookingGroup:string|null;offer:string|null;board:string|null;note:string|null;fromRoom:string|null;toRoom:string|null;guests:Array<{name:string;dateOfBirth:string|null;language:string|null;vip:boolean|null;previousStays:number|null}>;birthdays:Array<{name:string;dateOfBirth:string}>}};

function Back({label}:{label:string}){return <Link href="/housekeeping" className="mb-4 inline-flex items-center gap-2 text-[12px] font-semibold text-[var(--qf-accent)] hover:underline"><span aria-hidden>←</span>{label}</Link>}
function Head({children,action}:{children:ReactNode;action?:ReactNode}){return <header className="flex min-h-[51px] items-center justify-between gap-3 border-b border-[var(--qf-border)] px-5 py-[14px]"><h2 className="text-[14px] font-bold">{children}</h2>{action}</header>}
function Field({label,children}:{label:string;children:ReactNode}){return <label className="block text-[11.5px] font-semibold"><span className="mb-1.5 block">{label}</span>{children}</label>}

function fillMessage(template:string,vars:Record<string,string>){return Object.entries(vars).reduce((text,[key,value])=>text.replaceAll(`{${key}}`,value),template)}
function shiftIsoDate(date:string,days:number){const next=new Date(`${date}T00:00:00.000Z`);next.setUTCDate(next.getUTCDate()+days);return next.toISOString().slice(0,10)}
function DayPicker({date,today,onChange,t}:{date:string;today:string;onChange:(date:string)=>void;t:T}){
  return <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
    <button type="button" aria-label={t.previousDay} title={t.previousDay} onClick={()=>onChange(shiftIsoDate(date,-1))} className={`${button} border-[var(--qf-border)] bg-white px-2`}>◀️</button>
    <input type="date" value={date} onChange={(event)=>{if(event.target.value)onChange(event.target.value)}} className="h-9 w-[10.5rem] shrink-0 rounded-[7px] border border-[var(--qf-border)] bg-white px-2 text-[13px] outline-none focus:border-[var(--qf-accent)]"/>
    <button type="button" aria-label={t.nextDay} title={t.nextDay} onClick={()=>onChange(shiftIsoDate(date,1))} className={`${button} border-[var(--qf-border)] bg-white px-2`}>▶️</button>
    <button type="button" disabled={date===today} onClick={()=>onChange(today)} className={`${button} shrink-0 border-[var(--qf-border)] bg-white disabled:cursor-default disabled:opacity-50`}>{t.jumpToday}</button>
  </div>;
}
function Board({t,canAdmin,canHousekeeper}:{t:T;canAdmin:boolean;canHousekeeper:boolean}){
  const {locale}=useI18n();
  const copy=housekeepingRefreshMessages[locale];
  const showToast=useToast();
  const [refreshing,setRefreshing]=useState(false);
  const [summaryLoading,setSummaryLoading]=useState(true);
  const [boardLoading,setBoardLoading]=useState(true);
  const [roomSummary,setRoomSummary]=useState<{totalRooms:number;totalFloors:number}|null>(null);
  const [boardData,setBoardData]=useState<BoardData|null>(null);
  const [extraJobs,setExtraJobs]=useState<ExtraJobsData|null>(null);
  const [workDate,setWorkDate]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    async function loadRoomSummary(){
      try{
        const response=await fetch("/api/housekeeping/rooms?summary=1",{cache:"no-store",signal:controller.signal});
        if(!response.ok)return;
        const body=await response.json();
        if(!controller.signal.aborted)setRoomSummary(body);
      }catch{ /* Retain the last known counts if the request fails. */ }
      finally{if(!controller.signal.aborted)setSummaryLoading(false)}
    }
    void loadRoomSummary();
    const interval=window.setInterval(()=>void loadRoomSummary(),10000);
    return()=>{controller.abort();window.clearInterval(interval)};
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    let first=true;
    async function loadBoard(){
      if(first)setBoardLoading(true);
      try{
        const response=await fetch(`/api/housekeeping/rooms?board=1&locale=${locale}${workDate?`&date=${encodeURIComponent(workDate)}`:""}`,{cache:"no-store",signal:controller.signal});
        if(!response.ok)return;
        const body=await response.json() as BoardData;
        if(!controller.signal.aborted)setBoardData(body);
      }catch{ /* Keep the latest room board on transient failures. */ }
      finally{if(!controller.signal.aborted){setBoardLoading(false);first=false}}
    }
    void loadBoard();
    const interval=window.setInterval(()=>void loadBoard(),10000);
    return()=>{controller.abort();window.clearInterval(interval)};
  },[locale,workDate]);
  useEffect(()=>{
    const controller=new AbortController();
    async function loadExtraJobs(){
      try{
        const response=await fetch(`/api/housekeeping/extras/today?locale=${locale}${workDate?`&date=${encodeURIComponent(workDate)}`:""}`,{cache:"no-store",signal:controller.signal});
        if(!response.ok)return;
        const body=await response.json() as ExtraJobsData;
        if(!controller.signal.aborted)setExtraJobs(body);
      }catch{ /* Keep the latest extra jobs on transient failures. */ }
    }
    void loadExtraJobs();
    const interval=window.setInterval(()=>void loadExtraJobs(),10000);
    return()=>{controller.abort();window.clearInterval(interval)};
  },[locale,workDate]);
  async function toggleExtraJob(assignmentId:string,completed:boolean){
    const response=await fetch("/api/housekeeping/extras/today",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({assignmentId,completed})});
    if(!response.ok)throw new Error();
    setExtraJobs((current)=>{
      if(!current)return current;
      const update=(jobs:ExtraJobToday[])=>jobs.map(job=>job.assignmentId===assignmentId?{...job,completed}:job);
      return {...current,all:update(current.all),mine:update(current.mine)};
    });
  }
  async function addExtraComment(assignmentId:string,text:string){
    const response=await fetch("/api/housekeeping/extras/today",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({assignmentId,text})});
    if(!response.ok)throw new Error();
    const body=await response.json() as {comment:ExtraComment};
    setExtraJobs((current)=>{
      if(!current)return current;
      const update=(jobs:ExtraJobToday[])=>jobs.map(job=>{
        if(job.assignmentId!==assignmentId)return job;
        const comments=job.comments??[];
        if(comments.some(row=>row.id===body.comment.id))return job;
        return {...job,comments:[...comments,body.comment]};
      });
      return {...current,all:update(current.all),mine:update(current.mine)};
    });
  }
  const [lastImport,setLastImport]=useState<string|null|undefined>(undefined);
  useEffect(()=>{
    const controller=new AbortController();
    async function loadLastImport(){
      try{
        const response=await fetch("/api/housekeeping/refresh",{cache:"no-store",signal:controller.signal});
        if(!response.ok)return;
        const body=await response.json();
        if(!controller.signal.aborted)setLastImport(body.lastSuccessfulAt);
      }catch{ /* Keep the last known successful import time on transient failures. */ }
    }
    void loadLastImport();
    const interval=window.setInterval(()=>void loadLastImport(),10000);
    return()=>{controller.abort();window.clearInterval(interval)};
  },[]);
  async function refresh(){
    if(refreshing)return;
    setRefreshing(true);
    try{
      const response=await fetch("/api/housekeeping/refresh",{method:"POST"});
      const body=await response.json();
      if(response.status===202&&body.status==="queued")showToast({message:copy.ready,tone:"success"});
      else{
        const errors:Record<string,string>={ASA_XML_NAME_REQUIRED:copy.missing,INVALID_ASA_XML_NAME:copy.invalid,ASA_XML_NOT_FOUND:copy.notFound,UNAUTHENTICATED:copy.unauthenticated,FORBIDDEN:copy.forbidden,REFRESH_ALREADY_PENDING:copy.pending};
        showToast({message:errors[body.error]??copy.failed,tone:"error"});
      }
    }catch{showToast({message:copy.failed,tone:"error"})}
    finally{setRefreshing(false)}
  }
  const boardRooms=boardData?.floors.flatMap(floor=>floor.rooms)??[];
  const openCarry=(room:BoardRoom)=>Boolean(room.carriedOver)&&room.status!=="clean"&&room.status!=="inspected";
  const pinFirst=(a:BoardRoom,b:BoardRoom)=>(openCarry(a)&&a.arrival?0:1)-(openCarry(b)&&b.arrival?0:1)||a.number.localeCompare(b.number,undefined,{numeric:true});
  const arrivals=boardRooms.filter(room=>room.arrival).sort(pinFirst);
  const departures=boardRooms.filter(room=>room.departure||openCarry(room)).sort(pinFirst);
  const expressRooms=boardRooms.filter(room=>room.isExpress&&room.status==="dirty");
  const urgentRooms=boardRooms.filter(room=>room.isUrgent).sort((a,b)=>a.number.localeCompare(b.number,undefined,{numeric:true}));
  const extrasForDay=extraJobs&&extraJobs.date===(workDate||extraJobs.date)?extraJobs:null;
  const extrasMutable=Boolean(extrasForDay?.mutable);
  if(summaryLoading||boardLoading||(workDate&&boardData&&boardData.date!==workDate))return <BrandLoader label={t.loading}/>;
  return <div className="space-y-4">
  {refreshing?<BrandLoader label={t.loading} overlay/>:null}
  <section className="grid grid-cols-2 gap-[18px]"><Kpi label={t.totalRooms} value={roomSummary?new Intl.NumberFormat(locale).format(roomSummary.totalRooms):"?"} sub={roomSummary?`${new Intl.NumberFormat(locale).format(roomSummary.totalFloors)} ${roomSummary.totalFloors===1?t.floor:t.floors}`:""}/><Kpi label={t.express} value={new Intl.NumberFormat(locale).format(expressRooms.length)} sub=""/></section>
  <section className={card}>{boardData?.coverageGaps.length?<div className="space-y-2 border-b border-amber-200 bg-amber-50 px-5 py-3" role="status">{boardData.coverageGaps.map((gap)=><p key={gap.id} className="text-[13px] font-semibold leading-5 text-amber-950">{fillMessage(gap.rooms.length===1?t.awayAssignOne:t.awayAssignMany,{name:gap.name,rooms:gap.rooms.join(", ")})}</p>)}</div>:null}<header className="border-b border-[var(--qf-border)] px-5 py-[14px]"><div className="flex min-h-[51px] flex-wrap items-center justify-between gap-x-3 gap-y-2"><h2 className="text-[14px] font-bold">🧹 {t.roomOverview}{boardData?` · ${new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeZone:"UTC"}).format(new Date(`${boardData.date}T00:00:00.000Z`))}`:""}</h2><div className="flex flex-wrap items-center justify-end gap-2">{boardData?<DayPicker date={boardData.date} today={boardData.today||boardData.date} onChange={setWorkDate} t={t}/>:null}{canAdmin?<button type="button" onClick={()=>void refresh()} disabled={refreshing} aria-busy={refreshing} className={`${button} border-[var(--qf-border)] bg-white disabled:cursor-wait disabled:opacity-60`} title={t.refresh} aria-label={t.refresh}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.55-2.1L20 8M4 16l2.35 3.1A7 7 0 0 0 17.9 17"/></svg><span className="hidden sm:inline">{t.refresh}</span></button>:null}<button onClick={()=>window.print()} className={`${button} border-[var(--qf-border)] bg-white`} title={t.print}><span aria-hidden>🖨️</span><span className="hidden sm:inline">{t.print}</span></button></div></div>{lastImport!==undefined?<p className="mt-1 text-right text-[11px] font-normal text-[var(--qf-text-muted)]">{copy.lastImport}: {lastImport?<time dateTime={lastImport}>{new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeStyle:"short"}).format(new Date(lastImport))}</time>:copy.neverImported}</p>:null}</header><div className="px-5 py-4"><Legend t={t}/>{boardData?.floors.map(floor=><div key={floor.id} className="mb-4"><h3 className="mb-2 text-[11.5px] font-semibold uppercase tracking-[.5px] text-[var(--qf-text-light)]">{floor.name}</h3><div className="max-w-full overflow-x-auto pb-1 sm:overflow-visible sm:pb-0 print:overflow-visible"><div className="grid w-max grid-cols-[repeat(5,92px)] gap-2 sm:flex sm:w-auto sm:flex-wrap print:flex print:w-auto print:flex-wrap">{floor.rooms.map(room=><RoomTile key={room.id} room={room} t={t}/>)}</div></div></div>)}<p className="mt-5 border-t border-[var(--qf-border)] pt-4 text-[13px] text-[var(--qf-text-muted)]">⚡ {expressRooms.length?`${t.express}: ${expressRooms.map(room=>room.number).join(", ")}`:t.none}</p><p className="mt-1 text-[13px] font-semibold text-red-600">{t.urgent}: {urgentRooms.length?urgentRooms.map(room=>room.number).join(", "):t.none}</p></div></section>
  <section className={card}><Head>🛬🛫 {t.arrivalsDepartures}</Head><div className="px-5 py-3"><MovementGroup icon="🛬" label={t.arrivals}>{arrivals.length?arrivals.map(room=><Movement key={room.id} icon="🛬" tone={room.checkedIn?"green":"blue"} title={`${t.room} ${room.number}${room.arrivalGuestNames.length?` · ${room.arrivalGuestNames.join(", ")}`:""}`} meta={room.checkedIn?t.checkedIn:t.arrivalToday}/>):<EmptyMovement text={t.none}/>}</MovementGroup><MovementGroup icon="🛫" label={t.departures}>{departures.length?departures.map(room=><Movement key={room.id} icon={openCarry(room)?"↩️":"🛫"} tone={room.checkedOut?"green":"blue"} title={`${t.room} ${room.number}${room.departureGuestNames.length?` · ${room.departureGuestNames.join(", ")}`:""}`} meta={openCarry(room)?t.carriedOverCleaning:room.checkedOut?t.checkedOut:t.departureToday}/>):<EmptyMovement text={t.none}/>}</MovementGroup></div>  </section>
  {canAdmin&&extrasForDay?<ExtraJobsSection title={t.extraToday} jobs={extrasForDay.all} showEmployee canComplete={extrasMutable&&canAdmin} onToggle={toggleExtraJob} onComment={addExtraComment} locale={locale} t={t}/>:null}
  {canHousekeeper&&extrasForDay?<ExtraJobsSection title={canAdmin?t.myExtraToday:t.extraToday} jobs={extrasForDay.mine} showEmployee={false} canComplete={extrasMutable} onToggle={toggleExtraJob} onComment={addExtraComment} locale={locale} t={t}/>:null}
  </div>}
function Kpi({label,value,sub,danger}:{label:string;value:string;sub:string;danger?:boolean}){return <div className={`${card} px-5 py-[18px]`}><p className="mb-2 text-[11px] font-semibold uppercase tracking-[.6px] text-[var(--qf-text-light)]">{label}</p><p className={`text-[28px] font-bold leading-none ${danger?"text-red-600":""}`}>{value}</p><p className={`mt-2 w-fit text-[12px] text-[var(--qf-text-muted)] ${danger?"rounded-[5px] bg-red-100 px-2 py-0.5 font-semibold text-red-600":""}`}>{sub}</p></div>}
function RoomTile({room:r,t}:{room:BoardRoom;t:T}){const showExpress=r.isExpress&&r.status==="dirty";const carried=Boolean(r.carriedOver)&&r.status!=="clean"&&r.status!=="inspected";const statusLabel=showExpress?`${t.dirty} · ⚡ ${t.express}`:t[r.status];const labels=[`${t.assignedTo}: ${r.assignedUserName || t.unassigned}`,showExpress?t.express:null,r.isUrgent?t.urgent:null,r.linenChange?t.linenChange:null,r.checkedIn?t.occupied:null,r.arrival?t.arrivalToday:null,r.departure?t.departureToday:null,carried?t.carriedOverCleaning:null,r.checkedOut?t.checkedOut:null,...r.fromRooms.map(number=>`${t.fromRoom} ${number}`),...r.toRooms.map(number=>`${t.toRoom} ${number}`),r.hasReservationNote?t.reservationNote:null].filter((value):value is string=>Boolean(value));return <Link href={`/housekeeping/rooms/${r.id}`} prefetch={false} title={`${t.room} ${r.number}: ${statusLabel}${labels.length?` · ${labels.join(" · ")}`:""}`} aria-label={`${t.room} ${r.number}: ${statusLabel}${labels.length?` · ${labels.join(" · ")}`:""}`} style={roomTileStyle[r.status]} className="relative flex min-h-[82px] w-[92px] flex-col items-center justify-center rounded-[9px] border-[1.5px] px-1 pb-1 pt-5 font-bold transition duration-100 hover:z-[1] hover:scale-[1.06] hover:shadow-[0_4px_12px_rgba(0,0,0,.15)]"><span title={`${t.assignedTo}: ${r.assignedUserName || t.unassigned}`} className={`absolute left-1 right-1 top-1 text-center font-medium ${r.assignedUserName?"truncate text-right text-[9px] leading-3":"text-[8px] leading-none"}`}>{r.assignedUserName || t.unassigned}</span><b className="text-[19px] font-extrabold leading-none">{r.number}</b><span className="mt-[3px] text-[13px]">{r.status==="dirty"?"!":"✓"}</span>{r.isUrgent?<span className="mt-1 rounded-[3px] bg-red-600 px-1 py-[2px] text-[8px] font-extrabold uppercase leading-none tracking-wide text-white">{t.urgent}</span>:null}<span className="mt-1 flex max-w-[86px] flex-wrap justify-center gap-x-1 gap-y-[3px] text-[12px] leading-none">{showExpress?<span title={`${t.dirty} · ⚡ ${t.express}`}>⚡</span>:null}{r.linenChange?<span title={t.linenChange}>🧺</span>:null}{r.breakfastInRoom?<span title={t.breakfast}>🍽️</span>:null}{r.doNotDisturb?<span title={t.dnd}>🚫</span>:null}{r.noService?<span title={t.noService}>⛔</span>:null}{r.checkedIn?<span title={t.occupied}>👤</span>:null}{r.arrival?<span title={t.arrivalToday}>🛬</span>:null}{r.departure?<span title={t.departureToday}>🕐</span>:null}{carried?<span title={t.carriedOverCleaning}>↩️</span>:null}{r.checkedOut?<span title={t.checkedOut}>🛫</span>:null}{r.fromRooms.map(number=><span key={`from-${number}`} title={`${t.fromRoom} ${number}`}>← {number}</span>)}{r.toRooms.map(number=><span key={`to-${number}`} title={`${t.toRoom} ${number}`}>→ {number}</span>)}{r.hasReservationNote?<span title={t.reservationNote}>📝</span>:null}</span></Link>}
function Legend({t}:{t:T}) {
  const [expanded, setExpanded] = useState(false);
  const legendId = useId();
  return <div className="mb-[14px] text-[11.5px] text-[var(--qf-text-muted)]">
    <button type="button" aria-expanded={expanded} aria-controls={legendId} onClick={()=>setExpanded(value=>!value)} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-[7px] border border-[var(--qf-border)] px-3 text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--qf-accent)] sm:hidden print:hidden">
      {t.legend}
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={expanded?"rotate-180":""}><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <div id={legendId} className={`${expanded?"flex":"hidden"} mt-3 flex-wrap gap-2 sm:mt-0 sm:flex print:mt-0 print:flex`}>{roomStatuses.map(s=><span key={s} className="flex items-center gap-[5px]"><i className="h-[10px] w-[10px] rounded-[3px]" style={{background:statusColor[s]}}/>{t[s]}</span>)}<span className="w-full">🍽️ {t.breakfast} · 🚫 {t.dnd} · ⛔ {t.noService} · 👤 {t.occupied} · ⚡ {t.express} · <span className="font-extrabold uppercase text-red-600">{t.urgent}</span> · 🧺 {t.linenChange} · 🛬 {t.arrivalToday} · 🕐 {t.departureToday} · ↩️ {t.carriedOverCleaning} · 🛫 {t.checkedOut} · ← 78 {t.fromRoom} · → 78 {t.toRoom} · 📝 {t.reservationNote}</span></div>
  </div>;
}
function MovementGroup({icon,label,children}:{icon:string;label:string;children:ReactNode}){return <div className="mb-2 last:mb-0"><h3 className="flex items-center gap-1.5 py-2 text-[11.5px] font-bold uppercase tracking-[.5px] text-[var(--qf-text-light)]"><span aria-hidden>{icon}</span>{label}</h3><div className="divide-y divide-[var(--qf-border)]">{children}</div></div>}
function EmptyMovement({text}:{text:string}){return <p className="py-3 text-[12px] text-[var(--qf-text-muted)]">{text}</p>}
function Movement({icon,title,meta,tone="neutral"}:{icon:string;title:string;meta:string;tone?:"blue"|"green"|"amber"|"neutral"}){const toneClass={blue:"bg-blue-100",green:"bg-green-100",amber:"bg-amber-100",neutral:"bg-[var(--qf-background)]"}[tone];return <div className="flex min-h-[64px] items-center gap-3 py-[11px]"><span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[15px] ${toneClass}`}>{icon}</span><span className="min-w-0"><b className="block text-[13.5px] leading-[1.3]">{title}</b><small className="mt-0.5 block text-[12px] text-[var(--qf-text-muted)]">{meta}</small></span></div>}
function ExtraJobRow({job,showEmployee,canComplete,onToggle,onComment,locale,t}:{job:ExtraJobToday;showEmployee:boolean;canComplete:boolean;onToggle:(assignmentId:string,completed:boolean)=>Promise<void>;onComment:(assignmentId:string,text:string)=>Promise<void>;locale:string;t:T}){
  const [draft,setDraft]=useState("");
  const [saving,setSaving]=useState(false);
  const [posting,setPosting]=useState(false);
  const when=(value:string)=>new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeStyle:"short"}).format(new Date(value));
  async function toggle(completed:boolean,input:HTMLInputElement){
    setSaving(true);
    try{await onToggle(job.assignmentId,completed);}
    catch{input.checked=!completed;}
    finally{setSaving(false);}
  }
  async function add(){
    const text=draft.trim();
    if(!text||posting)return;
    setPosting(true);
    try{await onComment(job.assignmentId,text);setDraft("");}
    finally{setPosting(false);}
  }
  return <div className={`py-[11px] ${job.completed?"opacity-70":""}`}><div className="flex min-h-[44px] items-start gap-3">{canComplete?<input type="checkbox" className="mt-1" checked={job.completed} disabled={saving} onChange={event=>void toggle(event.currentTarget.checked,event.currentTarget)}/>:null}<span className="min-w-0 flex-1"><b className={`block text-[13.5px] leading-[1.3] ${job.completed?"line-through":""}`}>{job.description}</b><small className="mt-0.5 block text-[12px] text-[var(--qf-text-muted)]">{job.minutes} {t.minutes}{showEmployee?` · ${t.assignedTo} ${job.employeeName}`:""}</small><div className="mt-3"><p className="text-[11px] font-semibold text-[var(--qf-text-muted)]">{t.extraComments}</p><div className="mt-2 space-y-2">{(job.comments??[]).length?(job.comments??[]).map(row=><div key={row.id} className="rounded-[8px] bg-[var(--qf-background)] px-3 py-2.5"><p className="text-[12.5px] leading-[1.5]">{row.text}</p><p className="mt-1 text-[11px] text-[var(--qf-text-light)]">{row.author} · {when(row.createdAt)}</p></div>):<p className="text-[12px] text-[var(--qf-text-muted)]">{t.extraNoComments}</p>}</div>{canComplete?<div className="mt-2 flex gap-2"><input className="qf-field min-w-0 flex-1" maxLength={2000} value={draft} disabled={posting} placeholder={t.extraCommentPlaceholder} onChange={event=>setDraft(event.target.value)} onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();void add();}}}/> <button type="button" disabled={posting||!draft.trim()} onClick={()=>void add()} className={`${button} shrink-0 border-[var(--qf-border)] bg-white disabled:cursor-not-allowed disabled:opacity-60`}>{t.add}</button></div>:null}</div></span></div></div>;
}
function ExtraJobsSection({title,jobs,showEmployee,canComplete,onToggle,onComment,locale,t}:{title:string;jobs:ExtraJobToday[];showEmployee:boolean;canComplete:boolean;onToggle:(assignmentId:string,completed:boolean)=>Promise<void>;onComment:(assignmentId:string,text:string)=>Promise<void>;locale:string;t:T}){
  return <section className={card}><Head>{title}</Head><div className="divide-y divide-[var(--qf-border)] px-5">{jobs.length?jobs.map(job=><ExtraJobRow key={job.assignmentId} job={job} showEmployee={showEmployee} canComplete={canComplete} onToggle={onToggle} onComment={onComment} locale={locale} t={t}/>):<p className="py-4 text-[12px] text-[var(--qf-text-muted)]">{t.extraEmpty}</p>}</div></section>;
}

function Schedule({t}:{t:T}){const {locale}=useI18n();const toast=useToast();const [data,setData]=useState<ScheduleData|null>(null);const [selected,setSelected]=useState("");const [selectedRooms,setSelectedRooms]=useState<string[]>([]);const [jobs,setJobs]=useState<string[]>([]);const [allocating,setAllocating]=useState(false);useEffect(()=>{const controller=new AbortController();void fetch(`/api/housekeeping/schedule?locale=${locale}`,{cache:"no-store",signal:controller.signal}).then(async response=>{if(!response.ok)throw new Error();return response.json() as Promise<ScheduleData>}).then(schedule=>{if(controller.signal.aborted)return;setData(schedule);const employee=schedule.employees.find(item=>item.id===selected)??schedule.employees[0];if(employee){setSelected(employee.id);setSelectedRooms(employee.roomIds);setJobs(employee.extraJobIds)}}).catch(()=>{if(!controller.signal.aborted)setData(null)});return()=>controller.abort()},[locale,selected]);const choose=(employee:ScheduleData["employees"][number])=>{setSelected(employee.id);setSelectedRooms(employee.roomIds);setJobs(employee.extraJobIds)};const save=async(itemType:"room"|"extra",itemId:string,assigned:boolean)=>{if(!selected)return;const mode=document.querySelector<HTMLInputElement>('input[name="permanent"]:checked')?.value==="TODAY_ONLY"?"TODAY_ONLY":"PERMANENT";if(itemType==="room")setSelectedRooms(current=>assigned?[...current,itemId]:current.filter(id=>id!==itemId));else setJobs(current=>assigned?[...current,itemId]:current.filter(id=>id!==itemId));const response=await fetch("/api/housekeeping/schedule",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({employeeId:selected,itemType,itemId,mode,assigned})});if(!response.ok){const schedule=data;if(schedule){const employee=schedule.employees.find(item=>item.id===selected);if(employee){setSelectedRooms(employee.roomIds);setJobs(employee.extraJobIds)}}return}const refreshed=await fetch(`/api/housekeeping/schedule?locale=${locale}`,{cache:"no-store"});if(refreshed.ok){const schedule=await refreshed.json() as ScheduleData;setData(schedule);const employee=schedule.employees.find(item=>item.id===selected);if(employee){setSelectedRooms(employee.roomIds);setJobs(employee.extraJobIds)}}};const allocate=async()=>{if(allocating)return;setAllocating(true);try{const response=await fetch("/api/housekeeping/schedule/ai-allocate",{method:"POST"});if(!response.ok)throw new Error();toast({message:t.aiAllocateQueued,tone:"success"})}catch{toast({message:t.aiAllocateFailed,tone:"error"})}finally{setAllocating(false)}};if(!data)return <BrandLoader label={t.loading}/>;const roomNumber=(id:string)=>data.floors.flatMap(floor=>floor.rooms).find(room=>room.id===id)?.number;const extraDescription=(id:string)=>data.extras.find(extra=>extra.id===id)?.description;const assignmentLabel=t.dailyPlans==="Tagespläne"?"Zuweisung gilt:":t.dailyPlans==="Piani giornalieri"?"L'assegnazione vale:":"Assignment applies:";const permanent=t.dailyPlans==="Tagespläne"?"Dauerhaft":t.dailyPlans==="Piani giornalieri"?"Permanente":"Permanent";return <div className="space-y-5"><section className={`${card} flex min-h-[63px] flex-wrap items-center gap-[10px] px-5 py-4 text-[13px]`}><span>{assignmentLabel}</span><label className="flex cursor-pointer items-center gap-[5px]"><input type="radio" name="permanent" value="PERMANENT" defaultChecked/>{permanent}</label><label className="flex cursor-pointer items-center gap-[5px]"><input type="radio" name="permanent" value="TODAY_ONLY"/>{t.todayOnly}</label></section><div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_380px]"><section><h2 className="mb-[10px] text-[11.5px] font-bold uppercase tracking-[.5px] text-[var(--qf-text-light)]">{t.cleaner}</h2><div className="space-y-[10px]">{data?.employees.map(employee=><button key={employee.id} onClick={()=>choose(employee)} className={`w-full rounded-[10px] border bg-white p-3 text-left transition ${selected===employee.id?"border-[var(--qf-accent)] shadow-[0_0_0_2px_var(--qf-accent-soft)]":"border-[var(--qf-border)]"}`}><span className="flex items-center justify-between gap-3 text-[13px]"><b>👤 {employee.name}</b><small className="text-[11px] font-normal text-[var(--qf-text-light)]">{employee.completedMinutes}/{employee.assignedMinutes} {t.minutes}</small></span><i className="mt-[6px] block h-[6px] overflow-hidden rounded-[3px] bg-[var(--qf-border)]"><i className="block h-full bg-[var(--qf-accent)]" style={{width:`${employee.assignedMinutes?Math.min(100,employee.completedMinutes/employee.assignedMinutes*100):0}%`}}/></i>{employee.roomIds.length?<small className="mt-[6px] block text-[11px] text-[var(--qf-text-muted)]">{t.room} {employee.roomIds.map(roomNumber).filter(Boolean).join(", ")}</small>:null}{employee.extraJobIds.length?<small className="mt-0.5 block text-[11px] text-[var(--qf-accent)]">Extra: {employee.extraJobIds.map(extraDescription).filter(Boolean).join(", ")}</small>:null}</button>)}</div></section><div className="space-y-5"><section className={card}><Head>{t.reservedRooms}</Head><div className="p-5">{data?.floors.map(floor=><div key={floor.id} className="mb-4 last:mb-0"><h3 className="mb-[10px] text-[11.5px] font-bold uppercase tracking-[.5px] text-[var(--qf-text-light)]">{t.floor} {floor.name}</h3><div className="grid grid-cols-6 gap-[6px]">{floor.rooms.map(room=>{const assignedOther=Boolean(room.assignedToId&&room.assignedToId!==selected);const otherName=assignedOther?data.employees.find(employee=>employee.id===room.assignedToId)?.name:"";return <button key={room.id} type="button" disabled={!selected} title={[room.carriedOver?t.carriedOverCleaning:"",`${room.plannedMinutes} ${t.minutes}`,otherName||""].filter(Boolean).join(" · ")||undefined} onClick={()=>void save("room",room.id,!selectedRooms.includes(room.id))} className={`h-[42px] rounded-[6px] border-[1.5px] px-1 text-[12px] font-semibold disabled:cursor-not-allowed ${selectedRooms.includes(room.id)?"border-[var(--qf-accent)] bg-[var(--qf-accent)] text-white":assignedOther?"border-blue-200 bg-blue-100 text-blue-600":"border-[var(--qf-border)] bg-white text-[var(--qf-text-muted)]"}`}>{room.carriedOver?"↩️ ":""}{room.number}</button>})}</div></div>)}</div></section><section className={card}><Head action={<button type="button" disabled={allocating} onClick={()=>void allocate()} className={`${button} border-[var(--qf-border)] bg-white text-[var(--qf-text-muted)] disabled:cursor-not-allowed disabled:opacity-60`}>✨ {allocating?t.aiAllocating:t.aiSuggest}</button>}>{t.extraAssign}</Head><div className="grid grid-cols-2 gap-2 p-5">{data?.extras.map(extra=><button key={extra.id} disabled={!selected} onClick={()=>void save("extra",extra.id,!jobs.includes(extra.id))} className={`min-h-[75px] rounded-[6px] border-[1.5px] p-[10px] text-left text-[12px] leading-[1.35] ${jobs.includes(extra.id)?"border-[var(--qf-accent)] bg-[var(--qf-accent)] text-white":"border-[var(--qf-border)] bg-white text-[var(--qf-text-muted)]"}`}>{extra.description} <span className={jobs.includes(extra.id)?"text-white/75":"text-[var(--qf-text-light)]"}>({extra.minutes} {t.minutes})</span></button>)}</div></section></div></div></div>}

function Report({t}:{t:T}){
  const {locale}=useI18n();
  const [date,setDate]=useState("");
  const [data,setData]=useState<ReportData|null>(null);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);
    const query=date?`&date=${encodeURIComponent(date)}`:"";
    void fetch(`/api/housekeeping/report?locale=${locale}${query}`,{cache:"no-store",signal:controller.signal})
      .then(async response=>{if(!response.ok)throw new Error();return response.json() as Promise<ReportData>})
      .then(report=>{if(controller.signal.aborted)return;setData(report);if(!date)setDate(report.date)})
      .catch(()=>{if(!controller.signal.aborted)setData(null)})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false)});
    return()=>controller.abort();
  },[locale,date]);
  if(loading&&!data)return <BrandLoader label={t.loading}/>;
  if(!data)return <section className={`${card} p-5 text-[13px] text-red-600`}>{t.noRecords}</section>;
  const formatDay=(value:string)=>new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeZone:"UTC"}).format(new Date(`${value}T00:00:00.000Z`));
  const formatTime=(value:string|null)=>value?new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeStyle:"short"}).format(new Date(value)):t.notCompleted;
  return <div className="space-y-4">
    <section className={`${card} px-5 py-4`}>
      <p className="mb-3 text-[12px] text-[var(--qf-text-muted)]">{t.reportHelp}</p>
      <label className="block text-[11.5px] font-semibold"><span className="mb-1.5 block">{t.reportDate}</span>
        <select className="qf-field max-w-xs" value={date||data.date} onChange={event=>setDate(event.target.value)}>
          {data.availableDates.map(day=><option key={day} value={day}>{formatDay(day)}{day===data.today?` · ${t.todayOnly}`:""}</option>)}
        </select>
      </label>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label={t.extrasCompleted} value={String(data.extrasCompleted.length)} sub={`${data.extrasMissing.length} ${t.extrasMissing.toLowerCase()}`}/>
        <Kpi label={t.extrasMissing} value={String(data.extrasMissing.length)} sub={formatDay(data.date)} danger={data.extrasMissing.length>0}/>
        <Kpi label={t.roomsClean} value={String(data.roomsClean.length)} sub={`${data.roomsMissing.length} ${t.roomsMissing.toLowerCase()}`}/>
        <Kpi label={t.roomsMissing} value={String(data.roomsMissing.length)} sub={formatDay(data.date)} danger={data.roomsMissing.length>0}/>
      </div>
    </section>
    <ReportList title={`✅ ${t.extrasCompleted}`} empty={t.noRecords} rows={data.extrasCompleted.map(item=>({id:item.id,title:item.description,meta:`${item.minutes} ${t.minutes} · ${t.assignedTo} ${item.employeeName} · ${formatTime(item.completedAt)}`,comments:item.comments.map(row=>`${row.author} · ${formatTime(row.createdAt)} · ${row.text}`)}))}/>
    <ReportList title={`❗ ${t.extrasMissing}`} empty={t.noRecords} rows={data.extrasMissing.map(item=>({id:item.id,title:item.description,meta:`${item.minutes} ${t.minutes} · ${t.assignedTo} ${item.employeeName} · ${t.notCompleted}`,comments:item.comments.map(row=>`${row.author} · ${formatTime(row.createdAt)} · ${row.text}`)}))}/>
    <ReportList title={`✅ ${t.roomsClean}`} empty={t.noRecords} rows={data.roomsClean.map(item=>({id:item.id,title:`${t.room} ${item.number}`,meta:`${cleaningLabel(t, item.cleaningType)} · ${item.minutes} ${t.minutes} · ${item.employeeName?`${t.assignedTo} ${item.employeeName}`:t.unassigned} · ${formatTime(item.completedAt)}`}))}/>
    <ReportList title={`❗ ${t.roomsMissing}`} empty={t.noRecords} rows={data.roomsMissing.map(item=>({id:item.id,title:`${t.room} ${item.number}`,meta:`${cleaningLabel(t, item.cleaningType)} · ${item.minutes} ${t.minutes} · ${item.employeeName?`${t.assignedTo} ${item.employeeName}`:t.unassigned} · ${t.notCompleted}`}))}/>
  </div>;
}
function ReportList({title,empty,rows}:{title:string;empty:string;rows:Array<{id:string;title:string;meta:string;comments?:string[]}>}){
  return <section className={card}><Head>{title}</Head><div className="divide-y divide-[var(--qf-border)] px-5">{rows.length?rows.map(row=><div key={row.id} className="py-[11px]"><b className="block text-[13.5px] leading-[1.3]">{row.title}</b><small className="mt-0.5 block text-[12px] text-[var(--qf-text-muted)]">{row.meta}</small>{row.comments?.length?<div className="mt-2 space-y-1">{row.comments.map((line,index)=><p key={`${row.id}-${index}`} className="text-[12px] text-[var(--qf-text-muted)]">{line}</p>)}</div>:null}</div>):<p className="py-4 text-[12px] text-[var(--qf-text-muted)]">{empty}</p>}</div></section>;
}

function Settings({t}:{t:T}){const [tab,setTab]=useState<"floors"|"categories"|"rooms"|"extras">("floors");const tabs=[["floors",t.floors],["categories",t.categories],["rooms",t.rooms],["extras",t.extraJobs]] as const;return <div><div className="mb-4 flex gap-2 overflow-x-auto">{tabs.map(([id,label])=><button key={id} onClick={()=>setTab(id)} className={`shrink-0 rounded-full border px-3 py-1.5 text-[11.5px] font-semibold ${tab===id?"border-[var(--qf-accent)] bg-[var(--qf-accent)] text-white":"border-[var(--qf-border)] bg-white"}`}>{label}</button>)}</div>{tab==="floors"?<><Action href="#" label={t.addFloor}/><div className="grid gap-3 sm:grid-cols-2">{[1,2].map((f,i)=><div key={f} className={`${card} p-4`}><b className="text-[13px]">{t.floor} {f}</b><p className="mt-1 text-[11px] text-[var(--qf-text-muted)]">{i?6:10} {t.roomCount}</p></div>)}</div></>:null}{tab==="categories"?<><Action href="/housekeeping/settings/categories/new" label={t.addCategory}/><div className="space-y-2">{categories.map((c,i)=><div key={c.name} className={`${card} flex items-center gap-3 p-4`}><span className="text-lg">□</span><span className="min-w-0 flex-1"><b className="block text-[12px]">{c.name}</b><small className="text-[10.5px] text-[var(--qf-text-muted)]">Express {c.express} {t.minutes} · Normal {c.normal} {t.minutes} · {t.departures} {c.departure} {t.minutes}</small></span><Link href={`/housekeeping/settings/categories/new?edit=${i}`} title={t.edit} className="p-2 text-[var(--qf-accent)]">✎</Link></div>)}</div></>:null}{tab==="rooms"?<><Action href="/housekeeping/settings/rooms/new" label={t.addRoom}/><div className={`${card} overflow-x-auto`}><table className="w-full min-w-[650px] text-left text-[12px]"><thead className="bg-[#f9f8f6] text-[10px] uppercase text-[var(--qf-text-muted)]"><tr><th className="p-3">{t.room}</th><th>{t.category}</th><th>{t.floor}</th><th className="pr-3 text-right">{t.actions}</th></tr></thead><tbody>{rooms.map(r=><tr key={r.number} className="border-t border-[var(--qf-border)]"><td className="p-3 font-semibold">RN_{r.number} ({r.number})</td><td>{r.category}</td><td>{r.floor}</td><td className="pr-3 text-right"><Link href={`/housekeeping/settings/rooms/new?edit=${r.number}`} className="p-2 text-[var(--qf-accent)]">✎</Link></td></tr>)}</tbody></table></div></>:null}{tab==="extras"?<><Action href="/housekeeping/settings/extras/new" label={t.addExtra}/><div className="space-y-2">{extraJobs.map(([name,min],i)=><div key={name} className={`${card} flex items-center p-4`}><span className="min-w-0 flex-1"><b className="block text-[12px]">{name}</b><small className="text-[var(--qf-text-muted)]">{min} {t.minutes}</small></span><Link href={`/housekeeping/settings/extras/new?edit=${i}`} className="p-2 text-[var(--qf-accent)]">✎</Link></div>)}</div></>:null}</div>}
function Action({href,label}:{href:string;label:string}){return <div className="mb-3 flex justify-end"><Link href={href} className={`${button} border-[var(--qf-accent)] bg-[var(--qf-accent)] text-white`}>+ {label}</Link></div>}

function FormShell({title,children,t}:{title:string;children:ReactNode;t:T}){return <section className={`${card} max-w-2xl`}><Head>{title}</Head><form className="space-y-4 p-4" onSubmit={e=>e.preventDefault()}>{children}<div className="flex gap-2 border-t border-[var(--qf-border)] pt-4"><button className={`${button} border-[var(--qf-accent)] bg-[var(--qf-accent)] text-white`}>{t.save}</button><Link href="/housekeeping/settings" className={`${button} border-[var(--qf-border)] bg-white`}>{t.cancel}</Link></div></form></section>}
function CategoryForm({t}:{t:T}){return <FormShell title={t.categories} t={t}><Field label={t.name}><input className="qf-field" placeholder="Deluxe double room · Lake view"/></Field><div className="grid gap-4 sm:grid-cols-2"><Field label={t.expressCleaning}><input className="qf-field" type="number" defaultValue="20"/></Field><Field label={t.normalCleaning}><input className="qf-field" type="number" defaultValue="30"/></Field><Field label={t.departureCleaning}><input className="qf-field" type="number" defaultValue="45"/></Field><Field label={t.finalCleaning}><input className="qf-field" type="number" defaultValue="60"/></Field><Field label={t.cleaningFrequency}><select className="qf-field"><option>{t.daily}</option><option>{t.everySecondDay}</option><option>{t.weekly}</option><option>{t.onRequest}</option></select></Field><Field label={t.linenFrequency}><select className="qf-field"><option>{t.daily}</option><option>{t.everySecondDay}</option><option>{t.weekly}</option><option>{t.onRequest}</option></select></Field></div><p className="text-[10.5px] text-[var(--qf-text-muted)]">{t.internalNote}</p></FormShell>}
function RoomForm({t}:{t:T}){return <FormShell title={t.room} t={t}><div className="grid gap-4 sm:grid-cols-2"><Field label={t.roomName}><input className="qf-field" placeholder="RN_43"/></Field><Field label={t.roomNumber}><input className="qf-field" placeholder="43"/></Field><Field label={t.category}><select className="qf-field">{categories.map(c=><option key={c.name}>{c.name}</option>)}</select></Field><Field label={t.floor}><select className="qf-field"><option>{t.floor} 1</option><option>{t.floor} 2</option></select></Field></div><CheckField label={t.roomChecks} placeholder={t.newCheck} add={t.add}/><CheckField label={t.arrivalChecks} placeholder={t.newArrivalCheck} add={t.add}/></FormShell>}
function CheckField({label,placeholder,add}:{label:string;placeholder:string;add:string}){return <Field label={label}><div className="flex gap-2"><input className="qf-field" placeholder={placeholder}/><button type="button" className={`${button} shrink-0 border-[var(--qf-border)] bg-white`}>+ {add}</button></div></Field>}
function ExtraForm({t}:{t:T}){return <FormShell title={t.extraJobs} t={t}><Field label={t.label}><input className="qf-field" placeholder="Clean sauna"/></Field><Field label={t.time}><input className="qf-field" type="number" defaultValue="30"/></Field></FormShell>}

function RoomDetail({t,id}:{t:T;id:string}) {
  const {locale}=useI18n();
  const toast=useToast();
  const [room,setRoom]=useState<RoomDetailData|null>(null);
  const [failed,setFailed]=useState(false);
  const [saving,setSaving]=useState(false);
  const [noServiceChecked,setNoServiceChecked]=useState(false);
  const [preference,setPreference]=useState("DAILY");

  useEffect(()=>{
    const controller=new AbortController();
    void fetch(`/api/housekeeping/rooms?detailId=${encodeURIComponent(id)}&locale=${locale}`,{cache:"no-store",signal:controller.signal})
      .then(async response=>{
        if(!response.ok)throw new Error();
        const body=await response.json() as {room:RoomDetailData};
        if(!controller.signal.aborted){setFailed(false);setRoom(body.room);setNoServiceChecked(body.room.noService);setPreference(body.room.guestCleaningPreference||"DAILY")}
      })
      .catch(()=>{if(!controller.signal.aborted)setFailed(true)});
    return()=>controller.abort();
  },[locale,id]);

  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!room||saving)return;
    if(isOffline()){toast({message:offlineSaveMessage(locale),tone:"error"});return}
    setSaving(true);
    try {
      const form=new FormData(event.currentTarget);
      const status=String(form.get("cleanliness")||"");
      const breakfastInRoom=form.has("breakfastInRoom");
      const doNotDisturb=form.has("doNotDisturb");
      const guestCleaningPreference=room.canAdmin?preference:room.guestCleaningPreference;
      const noService=noServiceAfterSave({status:status||null,checkbox:noServiceChecked,previousPreference:room.guestCleaningPreference,nextPreference:guestCleaningPreference});
      const isUrgent=form.has("isUrgent");
      const statePayload:{status?:string;breakfastInRoom:boolean;doNotDisturb:boolean;noService:boolean;isUrgent:boolean;guestCleaningPreference?:string}={breakfastInRoom,doNotDisturb,noService,isUrgent};
      if(status)statePayload.status=status;
      if(room.canAdmin)statePayload.guestCleaningPreference=guestCleaningPreference;
      const response=await fetch(`/api/housekeeping/rooms/${room.id}/status`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(statePayload)});
      if(!response.ok){if(isOffline()||response.status===503)toast({message:offlineSaveMessage(locale),tone:"error"});return}

      let assignedCleanerId=room.assignedCleanerId;
      let assignedCleanerName=room.assignedCleanerName;
      if(room.canAdmin){
        const selectedCleanerId=String(form.get("assignedCleanerId")||"");
        if(selectedCleanerId!==String(room.assignedCleanerId||"")){
          const employeeId=selectedCleanerId||room.assignedCleanerId;
          if(employeeId){
            const assignmentResponse=await fetch("/api/housekeeping/schedule",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({employeeId,itemId:room.id,itemType:"room",mode:"TODAY_ONLY",assigned:Boolean(selectedCleanerId)})});
            if(!assignmentResponse.ok)return;
          }
          assignedCleanerId=selectedCleanerId||null;
          assignedCleanerName=room.cleaners.find(cleaner=>cleaner.id===selectedCleanerId)?.name??null;
        }
      }
      setNoServiceChecked(noService);
      setRoom({...room,status:(status||room.status) as RoomStatus,breakfastInRoom,doNotDisturb,noService,isUrgent,guestCleaningPreference,assignedCleanerId,assignedCleanerName});
    } finally {
      setSaving(false);
    }
  }

  if(failed)return <section className={`${card} p-5 text-[13px] text-red-600`}>{t.roomNotFound}</section>;
  if(!room)return <BrandLoader label={t.loading}/>;
  const reservation=room.reservation;
  const guest=reservation?.guests[0];
  const formatDate=(value:string)=>new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeZone:"UTC"}).format(new Date(`${value}T00:00:00.000Z`));
  const statuses=room.canAdmin?roomStatuses:housekeeperRoomStatuses;
  const currentStatusAllowed=room.canAdmin||isHousekeeperRoomStatus(room.status);

  return <div className="grid gap-4 lg:grid-cols-[1.15fr_.85fr]">
    {saving?<BrandLoader label={requestMessages[locale].loading} overlay/>:null}
    <section className={card}>
      <Head action={<span className="rounded-full px-2.5 py-1 text-[10px] font-bold text-white" style={{background:statusColor[room.status],color:room.status==="unassigned"||room.status==="inspectionInProgress"?"#0f172a":"#ffffff"}}>{room.isExpress?`${t[room.status]} · ⚡ ${t.express}`:t[room.status]}</span>}>{t.room} {room.number}</Head>
      {room.isArrivalToday?<div className="bg-blue-50 px-4 py-2.5 text-[11.5px] font-semibold text-blue-700">🛬 {t.arrivalToday}{guest?` · ${guest.name}`:""}</div>:null}
      <form className="space-y-4 p-4" onSubmit={save}>
        <Field label={t.cleaner}>
          {room.canAdmin?<select name="assignedCleanerId" className="qf-field" defaultValue={room.assignedCleanerId??""}><option value="">{t.unassigned}</option>{room.cleaners.map(cleaner=><option key={cleaner.id} value={cleaner.id}>{cleaner.name}</option>)}</select>:<select className="qf-field" value={room.assignedCleanerId??""} disabled aria-readonly="true"><option value={room.assignedCleanerId??""}>{room.assignedCleanerName||t.unassigned}</option></select>}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">{[["breakfastInRoom",t.breakfast,room.breakfastInRoom],["isUrgent",t.urgent,room.isUrgent],["doNotDisturb",t.dnd,room.doNotDisturb]].map(([key,label,checked])=><label key={String(key)} className="flex items-center gap-2 text-[12px]"><input name={String(key)} type="checkbox" defaultChecked={Boolean(checked)}/>{label}</label>)}<label className="flex items-center gap-2 text-[12px]"><input name="noService" type="checkbox" checked={noServiceChecked} onChange={(event)=>setNoServiceChecked(event.target.checked)}/>{t.noService}</label></div>
        <Field label={t.cleanliness}>
          <select name="cleanliness" className="qf-field" defaultValue={currentStatusAllowed?room.status:""}>
            {!currentStatusAllowed?<option value="">{t[room.status]}</option>:null}
            {statuses.map(status=><option key={status} value={status}>{t[status]}</option>)}
          </select>
        </Field>
        <Field label={t.guestWish}>
          <select name={room.canAdmin?"guestCleaningPreference":undefined} aria-label={t.guestWish} className="qf-field" value={preference} disabled={!room.canAdmin} aria-readonly={!room.canAdmin} onChange={(event)=>{const value=event.target.value;setPreference(value);setNoServiceChecked(value==="NONE");}}>
            <option value="DAILY">{t.guestCleaningDaily}</option><option value="EVERY_SECOND_DAY">{t.everySecondDay}</option><option value="AS_NEEDED">{t.guestCleaningAsNeeded}</option><option value="NONE">{"\u26d4"} {t.guestCleaningNone}</option>
          </select>
        </Field>
        <ChecklistSection label={t.roomChecks} checks={room.roomChecks} roomId={room.id} type="ROOM"/>
        {room.isArrivalToday?<ChecklistSection label={t.arrivalChecks} checks={room.arrivalChecks} roomId={room.id} type="ARRIVAL"/>:null}
        <button disabled={saving} className={`${button} border-[var(--qf-accent)] bg-[var(--qf-accent)] text-white disabled:cursor-wait disabled:opacity-60`}>{t.save}</button>
      </form>
    </section>
    <aside className="space-y-4">{reservation?<><DetailCard title={t.stay} meta={t.fromAsa} rows={[[t.arrival,formatDate(reservation.arrival)],[t.departure,formatDate(reservation.departure)],[t.days,String(reservation.days)],[t.status,stayStatusLabel(t, reservation.sourceStatus)],[t.people,peopleSummary(locale,reservation.adults,reservation.children)],["0-3",String(reservation.childK1??0)],["3-8",String(reservation.childK2??0)],["8-14",String(reservation.childK3??0)],[t.dailyMovements,t.dailyMovementsTime]]}/><DetailCard title={t.guest} meta={t.fromAsa} rows={[[t.guestName,guest?.name||"—"],[t.language,guest?.language||"—"],[t.vip,guest?.vip===null||guest?.vip===undefined?"—":guest.vip?t.yes:t.no],[t.previousStays,value(guest?.previousStays)],[t.bookingGroup,reservation.bookingGroup||"—"],[t.boardBasis,reservation.board||"—"],[t.offer,reservation.offer||"—"],[t.remark,reservation.note||"—"]]}/><section className={card}><Head>{t.birthdays}</Head>{reservation.birthdays.length?<div className="divide-y divide-[var(--qf-border)] px-4">{reservation.birthdays.map(person=><p key={`${person.name}-${person.dateOfBirth}`} className="py-2.5 text-[12px]">🎂 {person.name} · {formatDate(person.dateOfBirth)}</p>)}</div>:<p className="p-4 text-[11.5px] text-[var(--qf-text-muted)]">{t.noBirthdays}</p>}</section></>:<section className={card}><Head>{t.stay}</Head><p className="p-4 text-[11.5px] text-[var(--qf-text-muted)]">{t.noReservation}</p></section>}</aside>
    {room.departureReservation?<section className="space-y-4 lg:col-span-2" aria-label={t.departureToday}><h2 className="text-[14px] font-bold">{t.departureToday}</h2><DepartureDetails reservation={room.departureReservation} t={t}/></section>:null}
  </div>
}
function value(input:number|null|undefined){return input===null||input===undefined?"—":String(input)}
function peopleSummary(locale:"en"|"de"|"it",adults:number|null,children:number|null){if(adults===null&&children===null)return "—";const adultCount=adults??0,childCount=children??0;if(locale==="de")return `${adultCount} Erw., ${childCount} Kinder`;if(locale==="it")return `${adultCount} ${adultCount===1?"adulto":"adulti"}, ${childCount} ${childCount===1?"bambino":"bambini"}`;return `${adultCount} ${adultCount===1?"adult":"adults"}, ${childCount} ${childCount===1?"child":"children"}`}
function ChecklistSection({label,checks,roomId,type}:{label:string;checks:ChecklistItem[];roomId:string;type:"ROOM"|"ARRIVAL"}){const {locale}=useI18n();const toast=useToast();const [saving,setSaving]=useState<number|null>(null);async function change(item:ChecklistItem,checked:boolean,input:HTMLInputElement){if(isOffline()){input.checked=!checked;toast({message:offlineSaveMessage(locale),tone:"error"});return}setSaving(item.index);try{const response=await fetch(`/api/housekeeping/rooms/${roomId}/checks`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type,index:item.index,checked})});if(!response.ok){input.checked=!checked;if(response.status===503)toast({message:offlineSaveMessage(locale),tone:"error"})}}catch{input.checked=!checked;if(isOffline())toast({message:offlineSaveMessage(locale),tone:"error"})}finally{setSaving(null)}}return <div className="border-t border-[var(--qf-border)] pt-4"><p className="mb-2 text-[11px] font-bold">{label}</p>{checks.length?<div className="space-y-2">{checks.map(item=><label key={`${type}-${item.index}`} className="flex items-center gap-2 text-[11.5px]"><input type="checkbox" defaultChecked={item.checked} disabled={saving===item.index} onChange={event=>void change(item,event.currentTarget.checked,event.currentTarget)}/>{item.label}</label>)}</div>:<p className="text-[11.5px] text-[var(--qf-text-muted)]">{housekeepingMessages[locale].none}</p>}</div>}
function DetailCard({title,meta,rows}:{title:string;meta:string;rows:Array<[string,string]>}){return <section className={card}><Head action={<span className="text-[9px] font-bold text-[var(--qf-text-light)]">{meta}</span>}>{title}</Head><dl className="divide-y divide-[var(--qf-border)] px-4 text-[12px]">{rows.map(([label,rowValue])=><div key={label} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-3 py-2.5"><dt className="text-[var(--qf-text-muted)]">{label}</dt><dd className="break-words text-right font-medium">{rowValue}</dd></div>)}</dl></section>}

function DepartureDetails({reservation,t}:{reservation:NonNullable<RoomDetailData["reservation"]>;t:T}) {
  const {locale}=useI18n();
  const guest=reservation.guests[0];
  const formatDate=(value:string)=>new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeZone:"UTC"}).format(new Date(`${value}T00:00:00.000Z`));
  return <div className="grid gap-4 lg:grid-cols-2"><DetailCard title={t.stay} meta={t.fromAsa} rows={[[t.arrival,formatDate(reservation.arrival)],[t.departure,formatDate(reservation.departure)],[t.days,String(reservation.days)],[t.status,stayStatusLabel(t, reservation.sourceStatus)],[t.people,peopleSummary(locale,reservation.adults,reservation.children)],["0-3",String(reservation.childK1??0)],["3-8",String(reservation.childK2??0)],["8-14",String(reservation.childK3??0)],[t.dailyMovements,t.dailyMovementsTime]]}/><DetailCard title={t.guest} meta={t.fromAsa} rows={[[t.guestName,guest?.name||"—"],[t.language,guest?.language||"—"],[t.vip,guest?.vip===null||guest?.vip===undefined?"—":guest.vip?t.yes:t.no],[t.previousStays,value(guest?.previousStays)],[t.bookingGroup,reservation.bookingGroup||"—"],[t.boardBasis,reservation.board||"—"],[t.offer,reservation.offer||"—"],[t.remark,reservation.note||"—"]]}/></div>;
}
