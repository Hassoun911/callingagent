import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Phone, PhoneOff, PhoneOutgoing, Users, Info, Loader2, Calculator, ArrowRight, ChevronDown, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import "./solutions-conference.css";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const API = BASE + "/api/companies/3/solutions-conference";
type Role = "host" | "lebanon" | "canada";
type SecondCountry = "LB"|"CA"|"US";
type CallerIdOption={number:string;kind:"owned"|"verified";label:string};
const countryName = (country:SecondCountry) => country==="LB"?"Lebanon":country==="CA"?"Canada":"United States";
const localCanadian = (number: string) => number.replace(/^\+1(?=\d{10}$)/, "");
const localSecond = (number:string,country:SecondCountry) => country==="LB"?number.replace(/^\+961(?=\d{7,8}$)/,""):localCanadian(number);
const formatCanadian = (number:string) => {
  const digits=number.replace(/\D/g,"").replace(/^1(?=\d{10}$)/,"");
  return digits.length===10 ? digits.slice(0,3)+" "+digits.slice(3,6)+" "+digits.slice(6) : number;
};
type Conference = {
  id: string; callerId: string; started: number; maxSeconds: number;
  host: string; lebanon?: string; canada?: string;
  statuses: Record<Role,string>; canadianAttempts: number;
  auto?: {stage:string;lebanon:string;secondCountry?:SecondCountry;canada:string;rates:Record<Role,number>;error?:string};
};
type Status = { callerId: string; line: string; enabled: boolean; maxSeconds: number; lastLebanon?:string; lastHost?:string; lastSecondCountry?:SecondCountry; session: Conference | null };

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
  const [manualCallerId,setManualCallerId] = useState(false);
  const [verifiedId,setVerifiedId] = useState("");
  const [permissions,setPermissions] = useState<{canada:boolean;lebanon:boolean}|null>(null);
  const [quote,setQuote] = useState<{role:Role;number:string;perMinute:number}|null>(null);
  const [allQuote,setAllQuote] = useState<{key:string;rates:Record<Role,number>}|null>(null);
  const [lebanon,setLebanon] = useState("");
  const [secondCountry,setSecondCountry] = useState<SecondCountry>("LB");
  const [canada,setCanada] = useState("");
  const [confirmed,setConfirmed] = useState(false);
  const [liveConversation,setLiveConversation] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [expanded,setExpanded] = useState(true);
  const initialized=useRef(false);
  const q = useQuery<Status>({
    queryKey:["solutions-conference"], queryFn:()=>api(),
    refetchInterval:query=>query.state.data?.session ? 5000 : false,
    enabled:expanded, retry:false,
  });
  const s = q.data?.session;
  const callerIds=useQuery<{callerIds:CallerIdOption[]}>({
    queryKey:["solutions-caller-ids"], queryFn:()=>api("/caller-ids"),
    enabled:expanded&&!!q.data&&!s, staleTime:30000, retry:false,
  });
  const available=callerIds.data?.callerIds||[];
  const selectedAvailable=!callerIds.isError && available.some(x=>x.number===callerId);
  const callerIdReady=manualCallerId ? /^[+\d\s().-]+$/.test(callerId)&&callerId.replace(/\D/g,"").length>=8&&callerId.replace(/\D/g,"").length<=15 : selectedAvailable;
  function resetCallerId(next:string,manual:boolean) {
    setCallerId(next);setManualCallerId(manual);setVerifiedId("");setPermissions(null);setQuote(null);setAllQuote(null);setConfirmed(false);setError("");
  }
  useEffect(()=>{
    if(!q.data||initialized.current)return;
    initialized.current=true;
    const country=q.data.lastSecondCountry||"LB";
    setCallerId(q.data.callerId||"");
    setHost(formatCanadian(q.data.lastHost||""));
    setSecondCountry(country);
    setLebanon(country==="LB"?localSecond(q.data.lastLebanon||"",country):formatCanadian(q.data.lastLebanon||""));
  },[q.data]);
  const setupKey=JSON.stringify([callerId,host,lebanon,secondCountry,canada]);
  const quotedAll=allQuote?.key===setupKey;
  async function checkAllRates() {
    setBusy(true);setError("");setAllQuote(null);setConfirmed(false);setVerifiedId("");setPermissions(null);
    try {
      const result=await api("/auto-quote",{callerId,host,lebanon,secondCountry,canada});
      if(result.secondCountry!==secondCountry)throw new Error("Country confirmation changed. Check rates again.");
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
  const activeSecondCountry=s?.auto?.secondCountry||"LB";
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
    <section className="solutions-dialer">
      <header className="sc-hero">
        <div className="sc-hero-title">
          <div className="sc-hero-icon"><Users aria-hidden="true"/></div>
          <div><h2>Three-way conference</h2><p>One call. Three people. Your control.</p></div>
        </div>
        <div className="sc-hero-right">
          {expanded&&q.data&&<div className="sc-caller">
            <div className="sc-caller-select-wrap"><p>Caller ID shown</p>
              {s?<strong>{s.callerId}</strong>:<div className="sc-caller-select"><select aria-label="Outgoing caller ID" value={manualCallerId?"__manual__":callerId} disabled={busy} onChange={e=>{if(e.target.value==="__manual__")resetCallerId("",true);else resetCallerId(e.target.value,false)}}>
                {!manualCallerId&&!selectedAvailable&&<option value={callerId} disabled>{callerIds.isLoading?"Loading numbers…":callerId?formatCanadian(callerId)+" (check availability)":"Choose a number"}</option>}
                {available.map(x=><option key={x.number} value={x.number}>{x.number} · {x.kind==="owned"?"Twilio":"Verified"}{x.label&&x.label.replace(/\D/g,"")!==x.number.replace(/\D/g,"")?" · "+x.label:""}</option>)}
              <option value="__manual__">Enter manually…</option></select><ChevronDown aria-hidden="true"/></div>}
              {!s&&manualCallerId&&<div className="sc-manual-caller"><input aria-label="Manual caller ID number" type="tel" autoComplete="tel" placeholder="Phone number or +country code" value={callerId} maxLength={32} disabled={busy} onChange={e=>resetCallerId(e.target.value,true)}/><span aria-live="polite">{verifiedId&&quotedAll?"Verified · "+verifiedId:"Check all rates to verify this number"}</span></div>}
            </div>
          </div>}
          <button type="button" className="sc-toggle" onClick={()=>setExpanded(x=>!x)} aria-expanded={expanded}>{expanded?"Hide":"Open"}</button>
        </div>
      </header>
      {expanded&&<div className="sc-content">
        {q.isLoading&&<p className="sc-message"><Loader2 className="size-4 animate-spin"/>Checking conference service…</p>}
        {q.isError&&<p role="alert" className="sc-alert">{q.error instanceof Error?q.error.message:"Service unavailable"}</p>}
        {q.data&&<>
          {!q.data.enabled&&<p className="sc-warning">Calling is disabled until the conference service is activated. Existing AI and inbound routing remain unchanged.</p>}
          {!s ? <>
            <div className="sc-id-details">
              <span>{callerIds.isLoading?"Loading available caller IDs…":callerIds.isError?"Could not load caller IDs. Refresh the list.":available.length+" authorized caller ID"+(available.length===1?"":"s")+" · Your callback number stays independent."}</span>
              <div>{!manualCallerId&&<button type="button" className="sc-edit" onClick={()=>resetCallerId(callerId,true)} disabled={busy}>Enter caller ID manually</button>}<button type="button" className="sc-edit" onClick={()=>callerIds.refetch()} disabled={callerIds.isFetching||busy}><RefreshCw aria-hidden="true"/> Refresh list</button><a className="sc-edit" href="https://help.twilio.com/articles/223180048-Adding-a-verified-outbound-caller-ID-with-Twilio" target="_blank" rel="noopener noreferrer">Verify another number ↗</a></div>
            </div>
            <div className="sc-rowtitle"><h3>Participants</h3><span>01 / Setup</span></div>
            <div className="sc-participants">
              <article className="sc-card">
                <div className="sc-cardtop"><span className="sc-step">01</span><span className="sc-badge">{host?(host.replace(/\D/g,"")===localCanadian(q.data.lastHost||"").replace(/\D/g,"")?"Saved":"Entered"):"Not set"}</span></div>
                <div className="sc-cardmain"><h4>Your phone</h4><p>Rings first · independent callback</p>
                  <div className="sc-phone-input sc-direct-number"><span>+1</span><Input id="conference-host" aria-label="Your callback phone number" type="tel" placeholder="Your Canadian number" value={host} onChange={e=>{setHost(e.target.value);setAllQuote(null);setConfirmed(false)}}/></div>
                  <p className="sc-hint">Tap the number to change it</p>
                </div>
              </article>
              <article className="sc-card">
                <div className="sc-cardtop"><span className="sc-step">02</span><span className="sc-badge">{lebanon?(secondCountry===(q.data.lastSecondCountry||"LB")&&lebanon.replace(/\D/g,"")===localSecond(q.data.lastLebanon||"",secondCountry).replace(/\D/g,"")?"Saved":"Entered"):"Not set"}</span></div>
                <div className="sc-cardmain"><h4>Second participant</h4><p>Connects automatically</p>
                  <div className="sc-country-input"><select aria-label="Second participant country" value={secondCountry} onChange={e=>{const next=e.target.value as SecondCountry;setSecondCountry(next);setLebanon("");setAllQuote(null);setConfirmed(false)}}><option value="LB">Lebanon (+961)</option><option value="CA">Canada (+1)</option><option value="US">United States (+1)</option></select><ChevronDown aria-hidden="true"/></div>
                  <div className="sc-phone-input sc-direct-number"><span>{secondCountry==="LB"?"+961":"+1"}</span><Input id="conference-preview-lb" aria-label="Second participant phone number" type="tel" placeholder="Enter phone number" value={lebanon} onChange={e=>{setLebanon(e.target.value);setAllQuote(null);setConfirmed(false)}}/></div>
                </div>
              </article>
              <article className="sc-card sc-card-active">
                <div className="sc-cardtop"><span className="sc-step">03</span><span className="sc-badge sc-badge-blue">{canada?"Number entered":"Enter number"}</span></div>
                <div className="sc-cardmain"><h4>Canada / toll-free</h4><p>Joins when you press 1</p>
                  <div className="sc-phone-input"><span>+1</span><Input id="conference-preview-ca" aria-label="Canadian or toll-free participant number" type="tel" placeholder="Enter phone number" value={canada} onChange={e=>{setCanada(e.target.value);setAllQuote(null);setConfirmed(false)}}/></div>
                  <p className="sc-hint">Canadian and toll-free numbers accepted</p>
                </div>
              </article>
            </div>
            <div className="sc-flow" aria-label="Conference call sequence">
              <span><Phone aria-hidden="true"/>Answer your phone</span><ArrowRight aria-hidden="true" className="sc-arrow"/>
              <span><Users aria-hidden="true"/>Talk to {countryName(secondCountry)}</span><ArrowRight aria-hidden="true" className="sc-arrow"/>
              <span><b>1</b>Add participant 3</span>
            </div>
            <div className="sc-charges">
              <div><h4>Call charges</h4><p>Check all three rates and caller ID. No charges until you start.</p><p>When participant 2 is your selected caller ID, they see the Solutions line; participant 3 sees your chosen caller ID.</p></div>
              <button type="button" className="sc-quote" disabled={busy||!callerIdReady||!host.trim()||lebanon.trim().length<(secondCountry==="LB"?7:10)||canada.trim().length<10} onClick={checkAllRates}><Calculator aria-hidden="true"/> {busy?"Checking…":"Check all rates"}</button>
              {quotedAll&&allQuote&&<div className="sc-rates" aria-live="polite">
                <div><span>Your callback</span><strong>USD {allQuote.rates.host.toFixed(4)}/min</strong></div>
                <div><span>{countryName(secondCountry)}</span><strong>USD {allQuote.rates.lebanon.toFixed(4)}/min</strong></div>
                <div><span>Participant 3</span><strong>USD {allQuote.rates.canada.toFixed(4)}/min</strong></div>
                <p>Three connected: <strong>USD {(allQuote.rates.host+allQuote.rates.lebanon+allQuote.rates.canada).toFixed(4)}/min</strong> + conference fees. Taxes and surcharges may apply.</p>
              </div>}
            </div>
            <div className="sc-actions">
              <label className="sc-consent"><Checkbox checked={confirmed} disabled={!quotedAll} onCheckedChange={v=>setConfirmed(v===true)}/><span><strong>Approve rates after reviewing your quote.</strong><br/>I approve the first call to {formatCanadian(host)||"my phone"}, automatic dialing of {countryName(secondCountry)}, and Canada only after I press 1.</span></label>
              <button type="button" className="sc-start" aria-label="Start automated conference" disabled={!ready||!callerIdReady||!confirmed||!quotedAll||!permissions?.canada||!permissions?.lebanon} onClick={()=>act("/auto-start",{host,callerId,lebanon,secondCountry,canada,confirmedRates:allQuote?.rates,confirmPaidCall:true})}><Phone aria-hidden="true"/>Start conference</button>
            </div>
          </> : s.auto ? <>
            <div className="rounded-xl bg-blue-500/5 border border-blue-500/30 p-4 text-base leading-relaxed space-y-2">
              <p className="text-xl font-bold">Automated conference</p>
              <p>{s.auto.stage==="waiting-host"?"Answer your phone. The second participant will be dialed automatically.":s.auto.stage==="waiting-lebanon"||s.auto.stage==="dialing-lebanon"?"Connecting the second participant automatically…":s.auto.stage==="prompt-issued"?"Listen for the private prompt. Press 1 to call Canada, or 2 to continue without dialing.":s.auto.stage==="returning"?"Returning you to the second participant…":s.auto.stage==="dialing-canada"||s.auto.stage==="waiting-canada"?"Connecting the Canadian participant…":s.auto.stage==="connected"?"All three lines are connected.":s.auto.stage==="paused"?"Canada not dialed. You can request the voice prompt again when ready.":s.auto.error||"Automatic calling stopped."}</p>
              {s.auto.error&&s.auto.stage!=="error"&&<p className="text-destructive">{s.auto.error}</p>}
            </div>
            <div className="sc-participants sc-active-participants">{(["host","lebanon","canada"] as const).map((role,i)=><div key={role} className="sc-card">
              <div className="flex items-center justify-between gap-2"><h3 className="text-lg font-bold">{i+1}. {role==="host"?"Your phone":role==="lebanon"?countryName(activeSecondCountry):"Canadian participant"}</h3><span className={connected(role)?"rounded-full px-3 py-1 bg-emerald-500/15 text-sm font-bold text-emerald-700 dark:text-emerald-300":"rounded-full px-3 py-1 bg-muted text-sm font-bold text-muted-foreground"}>{connectedLabel(role)}</span></div>
              <p className="text-lg font-semibold tabular-nums">{role==="host"?s.host:role==="lebanon"?s.auto!.lebanon:s.auto!.canada}</p>
            </div>)}</div>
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
                  <Label htmlFor="conference-canada">Canadian or toll-free number (+1 automatic)</Label><Input id="conference-canada" type="tel" value={canada} onChange={e=>setCanada(e.target.value)} placeholder="10-digit Canadian number"/>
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
          {error&&<p role="alert" className="sc-alert">{error}</p>}
          <p className="sc-foot"><Info aria-hidden="true"/>30-minute limit · No recording · Carrier caller ID may vary. Let all participants know they are on a conference.</p>
        </>}
      </div>}
    </section>
  );
}
