import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Phone, PhoneOff, PhoneOutgoing, Users, Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const API = BASE + "/api/companies/3/solutions-conference";
type Role = "host" | "lebanon" | "canada";
const localCanadian = (number: string) => number.replace(/^\+1(?=\d{10}$)/, "");
type Conference = {
  id: string; callerId: string; started: number; maxSeconds: number;
  host: string; lebanon?: string; canada?: string;
  statuses: Record<Role,string>; canadianAttempts: number;
  auto?: {stage:string;lebanon:string;canada:string;rates:Record<Role,number>;error?:string};
};
type Status = { callerId: string; line: string; enabled: boolean; maxSeconds: number; lastLebanon?:string; session: Conference | null };

async function api(path = "", payload?: object) {
  const response = await fetch(API + path, payload ? {
    method:"POST", credentials:"include", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload),
  } : {credentials:"include",cache:"no-store"});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Conference service unavailable");
  return data;
}

export default function SolutionsConference() {
  const qc = useQueryClient();
  const [host,setHost] = useState("");
  const [callerId,setCallerId] = useState("");
  const [verifiedId,setVerifiedId] = useState("");
  const [permissions,setPermissions] = useState<{canada:boolean;lebanon:boolean}|null>(null);
  const [quote,setQuote] = useState<{role:Role;number:string;perMinute:number}|null>(null);
  const [allQuote,setAllQuote] = useState<{key:string;rates:Record<Role,number>}|null>(null);
  const [lebanon,setLebanon] = useState("");
  const [differentHost,setDifferentHost] = useState(false);
  const [canada,setCanada] = useState("");
  const [confirmed,setConfirmed] = useState(false);
  const [liveConversation,setLiveConversation] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [expanded,setExpanded] = useState(false);
  const q = useQuery<Status>({
    queryKey:["solutions-conference"], queryFn:()=>api(),
    refetchInterval:query=>query.state.data?.session ? 5000 : false,
    enabled:expanded, retry:false,
  });
  const s = q.data?.session;
  useEffect(()=>{
    if(q.data?.callerId) {
      setCallerId(previous=>previous||localCanadian(q.data!.callerId));
      setHost(previous=>previous||localCanadian(q.data!.callerId));
    }
  },[q.data?.callerId]);
  useEffect(()=>{if(q.data?.lastLebanon) setLebanon(previous=>previous||q.data!.lastLebanon!.replace(/^\+961(?=\d{7,8}$)/,""))},[q.data?.lastLebanon]);
  async function checkCallerId() {
    setBusy(true);setError("");setVerifiedId("");setPermissions(null);
    try { const result=await api("/check-caller-id",{callerId}); setVerifiedId(result.callerId); setPermissions(result.permissions || null); if(!differentHost) {setHost(localCanadian(result.callerId));setQuote(null)} }
    catch(err){setError(err instanceof Error?err.message:"Caller ID check failed.");}
    finally{setBusy(false)}
  }
  const setupKey=JSON.stringify([callerId,host,lebanon,canada]);
  const quotedAll=allQuote?.key===setupKey;
  async function checkAllRates() {
    setBusy(true);setError("");setAllQuote(null);setConfirmed(false);
    try {
      const result=await api("/auto-quote",{callerId,host,lebanon,canada});
      setVerifiedId(result.callerId);setPermissions({canada:true,lebanon:true});
      setAllQuote({key:setupKey,rates:result.rates});
    } catch(err){setError(err instanceof Error?err.message:"Could not verify all three numbers and rates.");}
    finally{setBusy(false);}
  }
  async function checkRate(role:Role,number:string) {
    setBusy(true);setError("");setQuote(null);
    try {const result=await api("/quote",{number,country:role==="lebanon"?"LB":"CA",host:role==="host",callerId:s?.callerId||verifiedId});
      setQuote({role,number,perMinute:result.perMinute});
    } catch(err){setError(err instanceof Error?err.message:"Could not retrieve destination rate.");}
    finally{setBusy(false)}
  }
  const quoted = (role:Role,number:string)=>quote?.role===role&&quote.number===number;
  const rateLabel = (role:Role,number:string)=>quoted(role,number)?`USD $${quote!.perMinute.toFixed(4)}/min + conference fee`:"Check destination rate first.";
  const ready = !!q.data?.enabled && !busy && !q.isError;
  const connected = (role:Role)=>s?.statuses[role] === "connected";
  const connectedLabel = (role:Role)=> {
    const status = s?.statuses[role];
    if (status === "connected") return "Connected";
    if (!status || status === "not-called") return "Not called";
    if (status === "in-progress") return "Answered — joining";
    if (status === "unconfirmed") return "Unconfirmed — do not redial";
    return status.replace(/-/g," ");
  };
  async function act(path:string,body:object) {
    setBusy(true); setError("");
    try { await api(path,body); }
    catch(err) { setError(err instanceof Error ? err.message : "Conference request failed."); }
    finally { setLiveConversation(false); setConfirmed(false); setQuote(null); setAllQuote(null); await qc.invalidateQueries({queryKey:["solutions-conference"]});setBusy(false); }
  }
  return (
    <section className="rounded-xl border border-border bg-card overflow-hidden shadow-sm">
      <button type="button" onClick={()=>setExpanded(x=>!x)} aria-expanded={expanded} className="w-full text-left flex items-center gap-4 p-5 sm:p-6">
        <span className="rounded-xl bg-blue-500/10 text-blue-600 p-3"><Users className="size-5" /></span>
        <div className="flex-1 min-w-0"><h2 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">Three-way conference</h2><p className="mt-1 text-sm font-medium text-muted-foreground">Canada · Lebanon · Solutions line</p></div>
        <span className="rounded-lg bg-blue-500/10 px-4 py-2 text-sm font-bold text-blue-700 dark:text-blue-300">{expanded?"Close":"Open"}</span>
      </button>
      {expanded&&<div className="border-t border-border p-4 sm:p-6 space-y-5 text-base [&_label]:leading-relaxed [&_label]:text-base [&_label]:font-semibold [&_input]:h-12 [&_input]:text-base [&_input]:font-semibold [&_button]:min-h-11 [&_button]:font-bold">
        {q.isLoading&&<p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="size-4 animate-spin"/>Checking conference service…</p>}
        {q.isError&&<p role="alert" className="text-sm text-destructive">{q.error instanceof Error?q.error.message:"Service unavailable"}</p>}
        {q.data&&<>
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="bg-secondary/50 rounded-xl border border-border p-4"><p className="text-sm font-bold text-foreground">Outgoing caller ID</p><p className="mt-1 text-xl font-bold tabular-nums break-all">{s?.callerId || verifiedId || "Not verified"}</p><p className="text-sm leading-relaxed text-muted-foreground">Carrier display can vary.</p></div>
            <div className="bg-secondary/50 rounded-xl border border-border p-4"><p className="text-sm font-bold text-foreground">Estimated 3-way rates (USD/min)</p><p className="mt-1 text-lg font-bold tabular-nums">$0.20 landline · $0.41 mobile</p><p className="text-sm leading-relaxed text-muted-foreground">Standard Twilio rates, excluding taxes and surcharges.</p></div>
          </div>
          {!q.data.enabled&&<p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">Calling is disabled until the conference service is activated. Existing AI and inbound routing remain unchanged.</p>}
          <div className="flex gap-3 items-start rounded-lg bg-muted/50 p-3 text-sm leading-relaxed text-muted-foreground"><Info className="size-4 shrink-0"/> Calls use billable minutes, with a 30-minute pilot limit. No recording. Let all callers know who is on the conference.</div>
          {!s ? <>
            <div className="rounded-xl border border-blue-500/25 bg-blue-500/5 p-4"><h3 className="text-lg font-bold text-foreground">How it works</h3><p className="mt-2 text-base leading-relaxed text-foreground"><strong>1. Answer your phone.</strong> <strong>2. Lebanon connects automatically.</strong> <strong>3. Press 1</strong> when you hear the private prompt to call Canada.</p></div>
            <div className="rounded-xl border border-border p-4 space-y-2">
              <Label htmlFor="conference-caller-id">Caller ID shown to others (+1 automatic)</Label>
              <Input id="conference-caller-id" type="tel" placeholder="10-digit Canadian number" value={callerId} onChange={e=>{setCallerId(e.target.value);setVerifiedId("");setPermissions(null);setQuote(null);setAllQuote(null);setConfirmed(false);if(!differentHost)setHost(e.target.value)}}/>
              <p className="text-sm leading-relaxed text-muted-foreground">{verifiedId?"Verified by Twilio: "+verifiedId:"Your own verified Canadian number. Check all rates below to verify it."}</p>
            </div>
            <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4 space-y-3">
              <Label htmlFor="conference-host">1. Your phone — rings first</Label>
              <Input id="conference-host" type="tel" placeholder="10-digit Canadian number" readOnly={!differentHost} value={host} onChange={e=>{setHost(e.target.value);setAllQuote(null);setConfirmed(false)}}/>
              <p className="text-sm leading-relaxed text-muted-foreground">Defaults to your personal caller ID. +1 automatic.</p>
              <label className="flex items-center gap-3 text-sm"><Checkbox checked={differentHost} onCheckedChange={v=>{const next=v===true;setDifferentHost(next);if(!next)setHost(localCanadian(verifiedId||callerId));setAllQuote(null);setConfirmed(false)}}/>Use a different callback phone</label>
            </div>
            <div className="rounded-xl border border-border p-4 space-y-2">
              <Label htmlFor="conference-preview-lb">2. Lebanon — connects automatically (+961)</Label>
              <Input id="conference-preview-lb" type="tel" placeholder="Local Lebanese number" value={lebanon} onChange={e=>{setLebanon(e.target.value);setAllQuote(null);setConfirmed(false)}}/>
            </div>
            <div className="rounded-xl border border-border p-4 space-y-2">
              <Label htmlFor="conference-preview-ca">3. Canada — press 1 to connect (+1)</Label>
              <Input id="conference-preview-ca" type="tel" placeholder="10-digit Canadian number" value={canada} onChange={e=>{setCanada(e.target.value);setAllQuote(null);setConfirmed(false)}}/>
            </div>
            <Button className="w-full sm:w-auto text-base px-6" variant="outline" disabled={busy||!callerId.trim()||!host.trim()||lebanon.trim().length<7||canada.trim().length<10} onClick={checkAllRates}>Check all rates</Button>
            {quotedAll&&allQuote&&<div className="rounded-xl border border-border bg-secondary/50 p-4 text-base space-y-2 tabular-nums">
              <p>Your callback: USD {allQuote.rates.host.toFixed(4)}/min</p>
              <p>Lebanon: USD {allQuote.rates.lebanon.toFixed(4)}/min</p>
              <p>Canada: USD {allQuote.rates.canada.toFixed(4)}/min</p>
              <p className="text-lg font-bold border-t border-border pt-2">Three connected: USD {(allQuote.rates.host+allQuote.rates.lebanon+allQuote.rates.canada).toFixed(4)}/min + conference fees</p>
            </div>}
            <label className="flex gap-3 items-start rounded-xl border border-border p-4 text-sm leading-relaxed"><Checkbox className="mt-1 size-5 shrink-0" checked={confirmed} disabled={!quotedAll} onCheckedChange={v=>setConfirmed(v===true)}/>I approve these rates, the first call to {host||"my phone"}, automatic Lebanon dialing, and Canada only after I press 1.</label>
            <Button className="w-full bg-blue-600 hover:bg-blue-700 text-white h-14 text-lg font-bold shadow-sm" disabled={!ready||!confirmed||!quotedAll||!permissions?.canada||!permissions?.lebanon} onClick={()=>act("/auto-start",{host,callerId,lebanon,canada,confirmedRates:allQuote?.rates,confirmPaidCall:true})}><Phone className="size-4"/> Start automated conference</Button>
          </> : s.auto ? <>
            <div className="rounded-xl bg-blue-500/5 border border-blue-500/30 p-4 text-base leading-relaxed space-y-2">
              <p className="text-xl font-bold">Automated conference</p>
              <p>{s.auto.stage==="waiting-host"?"Answer your phone. Lebanon will dial automatically.":s.auto.stage==="waiting-lebanon"||s.auto.stage==="dialing-lebanon"?"Connecting Lebanon automatically…":s.auto.stage==="prompt-issued"?"Listen for the private prompt. Press 1 to call Canada, or 2 to continue without dialing.":s.auto.stage==="returning"?"Returning you to Lebanon…":s.auto.stage==="dialing-canada"||s.auto.stage==="waiting-canada"?"Connecting the Canadian participant…":s.auto.stage==="connected"?"All three lines are connected.":s.auto.stage==="paused"?"Canada not dialed. You can request the voice prompt again when ready.":s.auto.error||"Automatic calling stopped."}</p>
              {s.auto.error&&s.auto.stage!=="error"&&<p className="text-destructive">{s.auto.error}</p>}
            </div>
            {(["host","lebanon","canada"] as const).map((role,i)=><div key={role} className="rounded-xl border border-border p-4 space-y-2">
              <div className="flex items-center justify-between gap-2"><h3 className="text-lg font-bold">{i+1}. {role==="host"?"Your phone":role==="lebanon"?"Lebanon":"Canadian participant"}</h3><span className={connected(role)?"rounded-full px-3 py-1 bg-emerald-500/15 text-sm font-bold text-emerald-700 dark:text-emerald-300":"rounded-full px-3 py-1 bg-muted text-sm font-bold text-muted-foreground"}>{connectedLabel(role)}</span></div>
              <p className="text-lg font-semibold tabular-nums">{role==="host"?s.host:role==="lebanon"?s.auto!.lebanon:s.auto!.canada}</p>
            </div>)}
            {s.auto.stage==="paused"&&connected("host")&&connected("lebanon")&&!s.canada&&<Button variant="outline" disabled={busy} onClick={()=>act("/auto-prompt",{sessionId:s.id})}>Play press-1 prompt again</Button>}
            {s.canada&&<Button variant="outline" disabled={busy} onClick={()=>act("/disconnect-canada",{sessionId:s.id})}>Disconnect Canada only</Button>}
            <div className="flex flex-wrap gap-3">
              <Button variant="destructive" disabled={busy} onClick={()=>act("/end",{sessionId:s.id})}><PhoneOff className="size-4"/> End conference</Button>
              <Button variant="outline" disabled={busy||q.isFetching} onClick={()=>q.refetch()}>Refresh status</Button>
            </div>
          </> : <>
            {(["host","lebanon","canada"] as const).map((role,i)=>
              <div key={role} className="rounded-xl border border-border p-4 space-y-3">
                <div className="flex items-center justify-between gap-2"><h3 className="text-lg font-bold">{i+1}. {role==="host"?"Your phone":role==="lebanon"?"Lebanon":"Canadian participant"}</h3><span className={`rounded-full px-3 py-1 text-sm capitalize font-bold ${connected(role)?"bg-emerald-500/15 text-emerald-700 dark:text-emerald-300":"bg-muted text-muted-foreground"}`}>{connectedLabel(role)}</span></div>
                {s[role]&&<p className="text-lg font-semibold tabular-nums">{s[role]}</p>}
                {role==="lebanon"&&!s.lebanon&&<>
                  <Label htmlFor="conference-lebanon">Lebanese number (+961 automatic)</Label><Input id="conference-lebanon" type="tel" placeholder="Local Lebanese number" value={lebanon} onChange={e=>setLebanon(e.target.value)}/>
                  <div className="flex items-center gap-2 flex-wrap"><Button variant="outline" size="sm" disabled={busy||lebanon.trim().length<7} onClick={()=>checkRate("lebanon",lebanon)}>Check Lebanon rate</Button><span className="text-sm leading-relaxed text-muted-foreground">{rateLabel("lebanon",lebanon)}</span></div>
                  <Button size="sm" disabled={!ready||!connected("host")||!liveConversation||!confirmed||lebanon.trim().length<7||!quoted("lebanon",lebanon)} onClick={()=>act("/dial",{sessionId:s.id,role,number:lebanon,confirmedRate:quote?.perMinute,confirmConnected:true,confirmPaidCall:true})}><PhoneOutgoing className="size-4"/> Dial Lebanon</Button>
                </>}
                {role==="canada"&&!s.canada&&<>
                  <Label htmlFor="conference-canada">Canadian number (+1 automatic)</Label><Input id="conference-canada" type="tel" value={canada} onChange={e=>setCanada(e.target.value)} placeholder="10-digit Canadian number"/>
                  <div className="flex items-center gap-2 flex-wrap"><Button size="sm" variant="outline" disabled={busy||!canada.trim()} onClick={()=>checkRate("canada",canada)}>Check Canada rate</Button><span className="text-sm leading-relaxed text-muted-foreground">{rateLabel("canada",canada)}</span></div>
                  <Button size="sm" disabled={!ready||!connected("host")||!connected("lebanon")||!liveConversation||!confirmed||!canada.trim()||s.canadianAttempts>=3||!quoted("canada",canada)} onClick={()=>act("/dial",{sessionId:s.id,role,number:canada,confirmedRate:quote?.perMinute,confirmConnected:true,confirmPaidCall:true})}><PhoneOutgoing className="size-4"/> Add Canadian caller</Button>
                  {!connected("lebanon")&&<p className="text-sm leading-relaxed text-muted-foreground">Connect and speak with Lebanon first.</p>}
                </>}
                {role==="canada"&&s.canada&&<Button variant="outline" size="sm" disabled={busy} onClick={()=>act("/disconnect-canada",{sessionId:s.id})}>Disconnect Canada only</Button>}
              </div>
            )}
            {["completed","failed","busy","no-answer","canceled"].includes(s.statuses.host)&&<p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">Your callback ended before the conference finished. End the conference if it does not reset automatically, then call your own phone again.</p>}
            <label className="flex gap-2 items-start text-sm"><Checkbox checked={liveConversation} onCheckedChange={v=>setLiveConversation(v===true)}/> {s.lebanon?"I am speaking with the Lebanese participant and both of us are ready to add Canada.":"I answered my phone and am ready to connect Lebanon."}</label>
            <label className="flex gap-2 items-center text-sm"><Checkbox checked={confirmed} onCheckedChange={v=>setConfirmed(v===true)}/>I confirm the additional billable call.</label>
            <div className="flex flex-wrap gap-3">
              <Button variant="destructive" disabled={busy} onClick={()=>act("/end",{sessionId:s.id})}><PhoneOff className="size-4"/> End conference</Button>
              <Button variant="outline" disabled={busy||q.isFetching} onClick={()=>q.refetch()}>Refresh status</Button>
            </div>
          </>}
          {error&&<p role="alert" className="rounded-lg bg-destructive/10 text-destructive p-4 text-base font-semibold">{error}</p>}
        </>}
      </div>}
    </section>
  );
}
