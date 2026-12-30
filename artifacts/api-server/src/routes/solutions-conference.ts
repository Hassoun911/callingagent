import { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, pool, phoneNumbersTable } from "@workspace/db";
import twilio from "twilio";
import {
  SOLUTIONS_COMPANY_ID, SOLUTIONS_LINE_ID, MAX_SECONDS, RING_SECONDS, MAX_CANADIAN_ATTEMPTS,
  normalizeConferencePhone, normalizeCallerId, collectCallerIds, parseSecondCountry, type SecondCountry, hasConferenceAccess, terminalCall, canDialNext, rateAccepted, destinationCountryMatches, pricingRegionMatches, finishedConference, distinctConferenceTargets, automaticLegCallerId, nextAutomaticAction, digitAuthorizesThird, PROMPT_GRACE_MS, PROMPT_TIMEOUT_MS, type AutoStage,
} from "../lib/solutions-conference-policy";

const router = Router();
export const solutionsConferenceVoiceRouter = Router();
const VOICE_ORIGIN = "https://callingagent.ca";
const PATH = "/companies/:id/solutions-conference";
const enabled = () => process.env.SOLUTIONS_CONFERENCE_ENABLED !== "false";
type Role = "host" | "lebanon" | "canada";
type Leg = { number: string; sid?: string; unknown?: boolean };
type Rates = Record<Role, number>;
type AutoPlan = {
  lebanon: string; secondCountry?: SecondCountry; canada: string; rates: Rates; stage: AutoStage;
  bothSince?: number; promptNonce?: string; promptedAt?: number; digitApproved?: boolean; error?: string;
};
type Session = {
  id: string; name: string; callerId: string; line: string; host: Leg;
  lebanon?: Leg; canada?: Leg; canadianAttempts: number; started: number; ended?: boolean; auto?: AutoPlan;
};
type Client = ReturnType<typeof twilio>;

class ConferenceError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function provider(): Client {
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN)
    throw new ConferenceError(503, "Twilio credentials are not configured.");
  return twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN, { timeout: 10000, autoRetry: false });
}

async function ownedLine() {
  const [line] = await db.select().from(phoneNumbersTable).where(and(
    eq(phoneNumbersTable.id, SOLUTIONS_LINE_ID), eq(phoneNumbersTable.companyId, SOLUTIONS_COMPANY_ID),
  ));
  if (!line?.isActive || !line.twilioSid?.startsWith("PN") || !normalizeConferencePhone(line.number, "CA"))
    throw new ConferenceError(409, "The original active Solutions Twilio line is unavailable.");
  return line;
}

async function geographyStatus(client: Client) {
  const [canada, lebanon] = await Promise.all(["US","LB"].map(iso => client.voice.v1.dialingPermissions.countries(iso).fetch()));
  return { canada: canada.lowRiskNumbersEnabled === true, lebanon: lebanon.lowRiskNumbersEnabled === true };
}
async function requireGeography(client: Client, secondCountry:SecondCountry="LB") {
  const permissions = await geographyStatus(client);
  if (!permissions.canada || (secondCountry==="LB"&&!permissions.lebanon))
    throw new ConferenceError(409, "Low-risk voice dialing must be enabled for the selected destinations.");
}
async function assertOwnedSolutionsLine(client:Client,line:Awaited<ReturnType<typeof ownedLine>>) {
  const owned = await client.incomingPhoneNumbers(line.twilioSid!).fetch();
  if (owned.phoneNumber !== line.number || owned.accountSid !== process.env.TWILIO_ACCOUNT_SID || owned.capabilities?.voice !== true)
    throw new ConferenceError(409,"Twilio line ownership could not be verified.");
  return owned;
}
async function callerIdFor(client: Client, line: Awaited<ReturnType<typeof ownedLine>>, requested: unknown) {
  const owned = await assertOwnedSolutionsLine(client,line);
  const override=normalizeCallerId(requested);
  if(!override) throw new ConferenceError(400,"Choose an authorized caller ID.");
  const account=owned.accountSid;
  // Exact matching prevents wildcard filtering or unverified requested IDs from passing.
  const [incoming,verified]=override===line.number ? [[owned],[]] : await Promise.all([
    client.incomingPhoneNumbers.list({phoneNumber:override,limit:10}),
    client.outgoingCallerIds.list({phoneNumber:override,limit:10}),
  ]);
  if(!collectCallerIds(incoming,verified,account).some(item=>item.number===override))
    throw new ConferenceError(409,"This caller ID is not verified in CallingAgent’s Twilio account. Verify the number once, refresh the list, and check rates again. No call was placed.");
  const lookup=await client.lookups.v2.phoneNumbers(override).fetch();
  if(!lookup.valid) throw new ConferenceError(409,"The selected caller ID is not valid.");
  return override;
}

// One persistent session and a database-backed mutex, including across processes.
// A reservation is committed before every provider request so retries cannot
// inadvertently launch the same billable call twice.
async function withLock<T>(fn: (store: { read: () => Promise<Session | null>; save: (s: Session) => Promise<void> }) => Promise<T>): Promise<T> {
  const conn = await pool.connect();
  try {
    await conn.query("SELECT pg_advisory_lock(187423, 3)");
    await conn.query(`CREATE TABLE IF NOT EXISTS ca_solutions_conference (
      company_id integer PRIMARY KEY, state jsonb NOT NULL
    )`);
    return await fn({
      read: async () => (await conn.query("SELECT state FROM ca_solutions_conference WHERE company_id=$1", [SOLUTIONS_COMPANY_ID])).rows[0]?.state ?? null,
      save: async (s) => { await conn.query(`INSERT INTO ca_solutions_conference(company_id,state) VALUES ($1,$2)
        ON CONFLICT(company_id) DO UPDATE SET state=excluded.state`, [SOLUTIONS_COMPANY_ID, JSON.stringify(s)]); },
    });
  } finally {
    try { await conn.query("SELECT pg_advisory_unlock(187423, 3)"); conn.release(); }
    catch { conn.release(true); }
  }
}

async function snapshot(client: Client, session: Session) {
  const conferences = await client.conferences.list({ friendlyName: session.name, limit: 5 });
  const conference = conferences.find(c => c.status !== "completed");
  const participants = conference ? await client.conferences(conference.sid).participants.list({ limit: 10 }) : [];
  const statuses = {} as Record<Role, string>;
  for (const role of ["host", "lebanon", "canada"] as const) {
    const leg = session[role];
    if (!leg) { statuses[role] = "not-called"; continue; }
    if (!leg.sid) { statuses[role] = "unconfirmed"; continue; }
    const call = await client.calls(leg.sid).fetch();
    const joined = participants.some(p => p.callSid === leg.sid && p.status === "connected");
    statuses[role] = joined && call.status === "in-progress" ? "connected" : call.status;
  }
  return { conference, statuses, joined: {
    host: statuses.host === "connected", lebanon: statuses.lebanon === "connected", canada: statuses.canada === "connected",
  } };
}
function expired(s: Session) {
  // Allow the ring timeout, provider queue and time-limit grace before permitting another session.
  return Date.now() > s.started + (MAX_SECONDS + 120) * 1000;
}
async function stopLeg(client: Client, leg?: Leg) {
  if (!leg?.sid) return;
  const call = await client.calls(leg.sid).fetch();
  if (terminalCall(call.status)) return;
  try { await client.calls(leg.sid).update({ status: call.status === "in-progress" ? "completed" : "canceled" }); }
  catch {
    const after = await client.calls(leg.sid).fetch();
    if (terminalCall(after.status)) return;
    await client.calls(leg.sid).update({ status: after.status === "in-progress" ? "completed" : "canceled" });
  }
}
function publicSession(s: Session, statuses?: Record<Role,string>) {
  return { id: s.id, callerId: s.callerId, started: s.started, maxSeconds: MAX_SECONDS, ended: !!s.ended,
    host: s.host.number, lebanon: s.lebanon?.number, canada: s.canada?.number,
    statuses: statuses ?? {host:"queued",lebanon:"not-called",canada:"not-called"}, canadianAttempts: s.canadianAttempts,
    auto: s.auto ? { stage:s.auto.stage, lebanon:s.auto.lebanon, secondCountry:s.auto.secondCountry||"LB", canada:s.auto.canada, rates:s.auto.rates, error:s.auto.error } : undefined };
}
function authorize(req: Request, res: Response): boolean {
  if (!req.isAuthenticated?.() || !req.user) { res.status(401).json({error:"Sign in first."}); return false; }
  if (!hasConferenceAccess(req.user.role, Number(req.params.id))) { res.status(403).json({error:"Solutions conference is restricted to the system administrator."}); return false; }
  return true;
}
async function handle(req: Request, res: Response, action: () => Promise<unknown>) {
  if (!authorize(req,res)) return;
  // Prevent cross-origin browser requests from initiating chargeable calls.
  if (req.method === "POST" && req.get("origin")) {
    try {
      if (new URL(req.get("origin")!).host !== req.get("host")) {
        res.status(403).json({error:"Cross-origin calls are not allowed."}); return;
      }
    } catch { res.status(403).json({error:"Invalid request origin."}); return; }
  }
  res.set("Cache-Control","no-store");
  try { res.json(await action()); }
  catch (err) {
    if (err instanceof ConferenceError) { res.status(err.status).json({error:err.message}); return; }
    req.log.error({ code: (err as {code?:unknown})?.code }, "Solutions conference operation failed");
    res.status(502).json({error:"Telephony operation could not be confirmed. Refresh before retrying; no automatic redial is performed."});
  }
}

router.get(PATH, (req,res) => handle(req,res,async () => {
  const line = await ownedLine();
  const client = provider();
  return withLock(async store => {
    const s = await store.read();
    const callerId = s?.callerId || normalizeCallerId(process.env.SOLUTIONS_CONFERENCE_DEFAULT_CALLER_ID) || "";
    const lastHost = s?.host?.number || normalizeConferencePhone(process.env.SOLUTIONS_CONFERENCE_DEFAULT_CALLBACK_PHONE,"CA") || normalizeConferencePhone(process.env.SOLUTIONS_CONFERENCE_DEFAULT_CALLER_ID,"CA") || "";
    const lastSecondCountry = s?.auto?.secondCountry || "LB";
    const lastLebanon = s?.auto?.lebanon || s?.lebanon?.number || normalizeConferencePhone(process.env.SOLUTIONS_CONFERENCE_DEFAULT_LEBANON,"LB") || "";
    if (!s || s.ended) return {callerId,lastHost,lastLebanon,lastSecondCountry,line:line.number,session:null,enabled:enabled(),maxSeconds:MAX_SECONDS};
    const status = await snapshot(client,s);
    if (finishedConference(status.statuses, !!status.conference, [s.host,s.lebanon,s.canada].some(leg=>!!leg?.unknown))) {
      s.ended = true;
      await store.save(s);
      return {callerId:s.callerId,lastHost,lastLebanon,lastSecondCountry,line:line.number,session:null,enabled:enabled(),maxSeconds:MAX_SECONDS};
    }
    return {callerId:s.callerId,lastHost,lastLebanon,lastSecondCountry,line:s.line,session:publicSession(s,status.statuses),enabled:enabled(),maxSeconds:MAX_SECONDS};
  });
}));

router.get(PATH + "/caller-ids", (req,res) => handle(req,res,async () => {
  const line=await ownedLine();
  const client=provider();
  const own=await assertOwnedSolutionsLine(client,line);
  const [incoming,verified]=await Promise.all([
    client.incomingPhoneNumbers.list({limit:1000,pageSize:100}),
    client.outgoingCallerIds.list({limit:1000,pageSize:100}),
  ]);
  return {callerIds:collectCallerIds([own,...incoming],verified,own.accountSid)};
}));

async function rateFor(client: Client, number: string, from: string, country: SecondCountry, allowTollFree = false) {
  // Basic Lookup is free (no paid Fields). Pricing returns US for Canadian
  // numbers, so independently verify the destination before allowing it.
  const lookup = await client.lookups.v2.phoneNumbers(number).fetch();
  if (!lookup.valid || !destinationCountryMatches(country,lookup.countryCode,allowTollFree ? number : undefined))
    throw new ConferenceError(409,"The destination is not a valid number in the selected country.");
  const rate = await client.pricing.v2.voice.numbers(number).fetch({originationNumber:from});
  const prices = rate.outboundCallPrices.filter(p=>p.currentPrice!=null).map(p=>Number(p.currentPrice)).filter(p=>Number.isFinite(p)&&p>=0);
  if (!pricingRegionMatches(country,lookup.countryCode,rate.isoCountry,allowTollFree ? number : undefined) || String(rate.priceUnit).toUpperCase() !== "USD" || !prices.length)
    throw new ConferenceError(409,"The destination country or USD rate could not be verified.");
  const perMinute = Math.max(...prices);
  if (perMinute > 0.50) throw new ConferenceError(409,"The destination exceeds the pilot rate limit of USD $0.50/minute.");
  return perMinute;
}

router.post(PATH + "/quote", (req,res) => handle(req,res,async () => {
  const country = req.body?.country;
  if (country !== "CA" && country !== "LB") throw new ConferenceError(400,"Choose Canada or Lebanon.");
  const allowTollFree = country === "CA" && req.body?.host !== true;
  const number = normalizeConferencePhone(req.body?.number,country,allowTollFree);
  if (!number) throw new ConferenceError(400,"Enter a valid destination.");
  const line = await ownedLine();
  const client = provider();
  const from = req.body?.host === true ? line.number : await callerIdFor(client,line,req.body?.callerId);
  return { number, perMinute:await rateFor(client,number,from,country,allowTollFree), currency:"USD" };
}));

router.post(PATH + "/check-caller-id", (req,res) => handle(req,res,async () => {
  const line = await ownedLine();
  const client = provider();
  const callerId = await callerIdFor(client,line,req.body?.callerId);
  const permissions = await geographyStatus(client);
  return { verified:true, callerId, permissions };
}));


/* Solutions-only automated pilot. Every paid leg is reserved under the same
 * database lock as the manual flow. Never redial after an ambiguous request. */
async function getAutoQuote(body: Record<string,unknown>) {
  const line = await ownedLine();
  const client = provider();
  const callerId = await callerIdFor(client,line,body.callerId);
  const host = normalizeConferencePhone(body.host,"CA");
  const secondCountry=parseSecondCountry(body.secondCountry);
  if(!secondCountry) throw new ConferenceError(400,"Choose Lebanon, Canada or United States for participant two.");
  const lebanon = normalizeConferencePhone(body.lebanon,secondCountry);
  const canada = normalizeConferencePhone(body.canada,"CA",true);
  if (!host) throw new ConferenceError(400,"Enter a valid Canadian callback number (not toll-free).");
  if (!lebanon) throw new ConferenceError(400,"Enter a valid second participant number for the selected country.");
  if (!canada) throw new ConferenceError(400,"Enter a valid Canadian or North American toll-free number for participant three.");
  if (!distinctConferenceTargets(host,line.number,callerId,lebanon,canada))
    throw new ConferenceError(400,"All three participants must be different. The third participant cannot be your callback, Solutions line or selected caller ID.");
  await requireGeography(client,secondCountry);
  const [hostRate,lebanonRate,canadaRate] = await Promise.all([
    rateFor(client,host,line.number,"CA"),rateFor(client,lebanon,automaticLegCallerId("lebanon",lebanon,line.number,callerId),secondCountry),rateFor(client,canada,callerId,"CA",true)
  ]);
  return {line,client,callerId,host,lebanon,secondCountry,canada,rates:{host:hostRate,lebanon:lebanonRate,canada:canadaRate}};
}
const remainingSeconds = (s: Session) => Math.max(1,Math.floor((s.started + MAX_SECONDS*1000-Date.now())/1000));
function addAutoHostConference(twiml: twilio.twiml.VoiceResponse, s: Session, label: string) {
  twiml.dial({timeLimit:remainingSeconds(s)}).conference({
    startConferenceOnEnter:true,endConferenceOnExit:false,beep:"true",record:"do-not-record",
    maxParticipants:3,waitUrl:"",region:"us1",participantLabel:label,
  },s.name);
}
function hostJoinXml(s: Session, initial = false) {
  const twiml = new twilio.twiml.VoiceResponse();
  if(initial) twiml.say("Solutions conference. Please tell everyone who is on this call. The second participant will be called automatically.");
  addAutoHostConference(twiml,s,initial?"host":"host-return-"+(s.auto?.promptNonce||randomUUID()));
  return twiml.toString();
}
function voiceConfirmUrl(id:string,nonce:string) {return VOICE_ORIGIN+"/api/solutions-conference/voice-confirm/"+id+"/"+nonce;}
function promptXml(s: Session) {
  const twiml = new twilio.twiml.VoiceResponse();
  const gather = twiml.gather({input:["dtmf"],numDigits:1,timeout:8,actionOnEmptyResult:true,method:"POST",action:voiceConfirmUrl(s.id,s.auto!.promptNonce!)});
  gather.say("The second participant is connected. Press 1 to call the third participant now. Press 2 to continue talking without calling.");
  // If Twilio ever continues after Gather, a safe fallback returns the host
  // without approval. The worker will not call Canada.
  addAutoHostConference(twiml,s,"host-fallback-"+s.auto!.promptNonce);
  return twiml.toString();
}
router.post(PATH+"/auto-quote",(req,res)=>handle(req,res,async()=>{
  const q=await getAutoQuote(req.body||{});
  return {callerId:q.callerId,host:q.host,lebanon:q.lebanon,secondCountry:q.secondCountry,canada:q.canada,rates:q.rates,currency:"USD"};
}));
let nextWorkerCheck=0;
router.post(PATH+"/auto-start",(req,res)=>handle(req,res,async()=>{
  if(!enabled()) throw new ConferenceError(409,"Conference calling is disabled.");
  if(req.body?.confirmPaidCall!==true) throw new ConferenceError(400,"Confirm the three current call rates before starting.");
  return withLock(async store=>{
    const old=await store.read();
    if(old&&!old.ended) throw new ConferenceError(409,"End the existing conference before starting another.");
    const q=await getAutoQuote(req.body||{});
    for(const role of ["host","lebanon","canada"] as const)
      if(!rateAccepted(q.rates[role],req.body?.confirmedRates?.[role])) throw new ConferenceError(409,"A call rate changed. Check all rates again.");
    const id=randomUUID();
    const s:Session={id,name:"ca-solutions-"+id,callerId:q.callerId,line:q.line.number,host:{number:q.host,unknown:true},
      canadianAttempts:0,started:Date.now(),auto:{lebanon:q.lebanon,secondCountry:q.secondCountry,canada:q.canada,rates:q.rates,stage:"waiting-host"}};
    await store.save(s);
    try {
      const call=await q.client.calls.create({from:s.line,to:s.host.number,twiml:hostJoinXml(s,true),timeout:RING_SECONDS,timeLimit:MAX_SECONDS,record:false});
      s.host={number:q.host,sid:call.sid};
    } catch(err) {
      if((err as {status?:number})?.status && (err as {status:number}).status>=400 && (err as {status:number}).status<500) {s.ended=true;s.host.unknown=false;}
      s.auto!.stage="error";s.auto!.error="The callback could not be confirmed. No automatic retries.";
      await store.save(s);throw err;
    }
    await store.save(s);
    nextWorkerCheck=0;
    return {session:publicSession(s)};
  });
}));
type Store = {read:()=>Promise<Session|null>;save:(s:Session)=>Promise<void>};
async function markAutoError(s:Session,store:Store,message:string) {
  s.auto!.stage="error";s.auto!.error=message;await store.save(s);
}
async function autoDial(client:Client,s:Session,store:Store,role:"lebanon"|"canada") {
  const a=s.auto!;
  if(s[role] || (role==="canada" && (!a.digitApproved || s.canadianAttempts>=MAX_CANADIAN_ATTEMPTS))) return;
  const line=await ownedLine();
  if(line.number!==s.line || await callerIdFor(client,line,s.callerId)!==s.callerId) return markAutoError(s,store,"Caller ID or Solutions line changed. End the conference.");
  await requireGeography(client,a.secondCountry||"LB");
  const number=a[role];
  const from=automaticLegCallerId(role,number,s.line,s.callerId);
  if(!rateAccepted(await rateFor(client,number,from,role==="lebanon"?(a.secondCountry||"LB"):"CA",role==="canada"),a.rates[role]))
    return markAutoError(s,store,"The destination rate changed. End and check current rates; no unapproved call was placed.");
  const status=await snapshot(client,s);
  if(!status.conference||!canDialNext(role,status.joined)) return;
  const remaining=remainingSeconds(s);
  if(remaining<60) return markAutoError(s,store,"Less than one minute remains. End and start a new conference.");
  a.stage=role==="lebanon"?"dialing-lebanon":"dialing-canada";
  if(role==="canada")s.canadianAttempts++;
  s[role]={number,unknown:true};
  await store.save(s); // durable reservation BEFORE the provider call
  try {
    const participant=await client.conferences(status.conference.sid).participants.create({
      from,to:number,label:role+"-"+randomUUID(),timeout:RING_SECONDS,timeLimit:remaining,
      earlyMedia:false,beep:"true",record:false,conferenceRecord:"do-not-record",maxParticipants:3,startConferenceOnEnter:true,endConferenceOnExit:false
    });
    s[role]={number,sid:participant.callSid};
    a.stage=role==="lebanon"?"waiting-lebanon":"waiting-canada";
    await store.save(s);
  } catch(err) {
    const code=(err as {status?:number})?.status;
    if(code&&code>=400&&code<500)delete s[role];
    await markAutoError(s,store,"Carrier request could not be confirmed; no automatic redial. End the conference before retrying.");
  }
}
async function issueAutoPrompt(client:Client,s:Session,store:Store) {
  if(!s.host.sid||!s.auto||remainingSeconds(s)<60) return;
  const status=await snapshot(client,s);
  if(!status.conference||!status.joined.host||!status.joined.lebanon||status.joined.canada) return;
  const a=s.auto;
  a.stage="prompt-issued";a.promptNonce=randomUUID();a.promptedAt=Date.now();a.digitApproved=false;
  await store.save(s);
  try {await client.calls(s.host.sid).update({twiml:promptXml(s)});}
  catch { await markAutoError(s,store,"Voice prompt could not be confirmed. No third number was dialed."); }
}
router.post(PATH+"/auto-prompt",(req,res)=>handle(req,res,async()=>{
  if(!enabled())throw new ConferenceError(409,"Conference calling is disabled.");
  return withLock(async store=>{
    const s=await store.read();
    if(!s||s.ended||expired(s)||!s.auto||s.id!==req.body?.sessionId||s.canada||s.auto.stage!=="paused")
      throw new ConferenceError(409,"No matching two-way conversation ready for a new prompt.");
    await issueAutoPrompt(provider(),s,store);
    return {session:publicSession(s)};
  });
}));
// Twilio posts the signed host-only DTMF result to an absolute HTTPS URL.
// No browser cookie or unsigned request can authorize a third participant.
solutionsConferenceVoiceRouter.post("/solutions-conference/voice-confirm/:id/:nonce",async(req,res)=>{
  const id=String(req.params.id),nonce=String(req.params.nonce);
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const token=process.env.TWILIO_AUTH_TOKEN,signature=req.header("x-twilio-signature");
  if(!uuid.test(id)||!uuid.test(nonce)||!token||!signature||req.body?.AccountSid!==process.env.TWILIO_ACCOUNT_SID||
      !twilio.validateRequest(token,signature,voiceConfirmUrl(id,nonce),req.body||{})) {res.sendStatus(403);return;}
  try {
    const xml=await withLock(async store=>{
      const s=await store.read();
      if(!s||s.ended||expired(s)||!s.auto||s.id!==id||s.host.sid!==req.body?.CallSid||s.auto.promptNonce!==nonce) return null;
      // First signed response decides. A provider retry cannot change consent
      // or issue another billable request.
      if(s.auto.stage==="prompt-issued") {
        s.auto.digitApproved=digitAuthorizesThird(req.body?.Digits);
        s.auto.stage="returning";await store.save(s);
      }
      return hostJoinXml(s,false);
    });
    if(!xml){res.sendStatus(409);return;}
    nextWorkerCheck=0;res.type("text/xml").send(xml);
  } catch {res.sendStatus(503);}
});
async function cleanAuto(client:Client,s:Session,store:Store,activeConference?:{sid:string}) {
  for(const role of ["canada","lebanon","host"] as const)await stopLeg(client,s[role]);
  if(activeConference) {
    const c=await client.conferences(activeConference.sid).fetch();
    if(c.status!=="completed")await client.conferences(activeConference.sid).update({status:"completed"});
  }
  if([s.host,s.lebanon,s.canada].some(leg=>leg?.unknown)) {
    await markAutoError(s,store,"Known calls stopped. An unconfirmed request needs reconciliation; no automatic redial.");
    return;
  }
  s.ended=true;await store.save(s);
}
async function automaticTick(s:Session,store:Store) {
  const a=s.auto!;
  const client=provider();
  const status=await snapshot(client,s);
  if(terminalCall(status.statuses.host)||expired(s)) {
    await cleanAuto(client,s,store,status.conference);return;
  }
  if(!enabled()||a.stage==="error")return;
  // A crash between reservation and provider result must never retry a leg.
  if(a.stage==="dialing-lebanon"||a.stage==="dialing-canada") {
    await markAutoError(s,store,"A call request was interrupted. End and reconcile; no automatic retry.");return;
  }
  if(a.stage==="waiting-lebanon") {
    if(terminalCall(status.statuses.lebanon)) {
      await markAutoError(s,store,"The second participant did not stay connected. No third call was placed.");return;
    }
    if(status.joined.host&&status.joined.lebanon&&!a.bothSince){a.bothSince=Date.now();await store.save(s);}
    else if((!status.joined.host||!status.joined.lebanon)&&a.bothSince){delete a.bothSince;await store.save(s);}
  }
  if(a.stage==="prompt-issued"&&Date.now()-(a.promptedAt||0)>PROMPT_TIMEOUT_MS) {
    await markAutoError(s,store,"Voice prompt timed out. No third call was placed.");return;
  }
  const action=nextAutomaticAction(a.stage,status.joined,a.bothSince,Date.now(),!!a.digitApproved);
  if(action==="dial-lebanon")await autoDial(client,s,store,"lebanon");
  if(action==="prompt")await issueAutoPrompt(client,s,store);
  if(action==="dial-canada")await autoDial(client,s,store,"canada");
  if(action==="pause"){a.stage="paused";await store.save(s);}
  if(a.stage==="waiting-canada") {
    if(status.joined.canada){a.stage="connected";await store.save(s);}
    else if(terminalCall(status.statuses.canada))await markAutoError(s,store,"The Canadian participant did not stay connected.");
  }
}
// Persistent plan plus DB advisory lock protects against duplicate workers.
// Idle checks do not make provider requests; active calls are checked every 2.5s.
let workerBusy=false;
const automaticWorker=setInterval(async()=>{
  if(workerBusy||Date.now()<nextWorkerCheck||!process.env.TWILIO_ACCOUNT_SID||!process.env.TWILIO_AUTH_TOKEN)return;
  workerBusy=true;
  try {
    const result=await pool.query("SELECT 1 FROM ca_solutions_conference WHERE company_id=$1 AND state ? 'auto' AND COALESCE(state->>'ended','false') <> 'true'",[SOLUTIONS_COMPANY_ID]);
    if(!result.rowCount){nextWorkerCheck=Date.now()+10000;return;}
    await withLock(async store=>{
      const s=await store.read();
      if(s?.auto&&!s.ended) {
        try{await automaticTick(s,store);}
        catch{ if(s.auto.stage!=="error") await markAutoError(s,store,"Carrier status could not be confirmed. No automatic retry; end the conference if needed."); }
      }
    });
  } catch {nextWorkerCheck=Date.now()+10000;}
  finally{workerBusy=false;}
},2500);
automaticWorker.unref();

router.post(PATH + "/start", (req,res) => handle(req,res,async () => {
  if (!enabled())
    throw new ConferenceError(409,"Conference calling is disabled pending administrator activation.");
  if (req.body?.confirmPaidCall !== true) throw new ConferenceError(400,"Confirm the usage charges before starting.");
  const host = normalizeConferencePhone(req.body?.host,"CA");
  if (!host) throw new ConferenceError(400,"Enter a valid Canadian callback number.");
  const line = await ownedLine();
  if (host === line.number) throw new ConferenceError(400,"Enter a different callback number from the Solutions line.");
  const client = provider();
  return withLock(async store => {
    const old = await store.read();
    if (old && !old.ended) throw new ConferenceError(409,"End the existing conference before starting another.");
    const callerId = await callerIdFor(client,line,req.body?.callerId);
    await requireGeography(client);
    if (!rateAccepted(await rateFor(client,host,line.number,"CA"),req.body?.confirmedRate)) throw new ConferenceError(409,"The call rate has not been accepted or has changed. Check the rate again.");
    const id = randomUUID();
    const s:Session = { id, name:"ca-solutions-"+id, callerId, line:line.number, host:{number:host,unknown:true}, canadianAttempts:0, started:Date.now() };
    await store.save(s);
    // No new webhook, number configuration, recording or AI change is needed.
    const twiml = new twilio.twiml.VoiceResponse();
    twiml.say("You are joining the Solutions conference. Please tell each person who is on the call.");
    twiml.dial({timeLimit:MAX_SECONDS}).conference({
      startConferenceOnEnter:true,endConferenceOnExit:true,beep:"true",record:"do-not-record",
      maxParticipants:3,waitUrl:"",region:"us1",participantLabel:"host",
    },s.name);
    try {
      const call = await client.calls.create({from:line.number,to:host,twiml:twiml.toString(),timeout:RING_SECONDS,timeLimit:MAX_SECONDS,record:false});
      s.host = {number:host,sid:call.sid};
    } catch (err) {
      const code = (err as {status?:number})?.status;
      if (code && code >= 400 && code < 500) { s.ended = true; s.host.unknown = false; await store.save(s); }
      throw err;
    }
    await store.save(s);
    return {session:publicSession(s)};
  });
}));

router.post(PATH + "/dial", (req,res) => handle(req,res,async () => {
  if (!enabled()) throw new ConferenceError(409,"Conference calling is disabled.");
  const role: unknown = req.body?.role;
  if (role !== "lebanon" && role !== "canada") throw new ConferenceError(400,"Choose Lebanon or Canada.");
  if (req.body?.confirmPaidCall !== true || req.body?.confirmConnected !== true)
    throw new ConferenceError(400,"Confirm the active conversation and call charges first.");
  const number = normalizeConferencePhone(req.body?.number,role === "lebanon" ? "LB" : "CA",role==="canada");
  if (!number) throw new ConferenceError(400,"Enter a valid number with the correct country code.");
  const line = await ownedLine();
  const client = provider();
  return withLock(async store => {
    const s = await store.read();
    if (!s || s.id !== req.body?.sessionId || s.ended || expired(s)) throw new ConferenceError(409,"No matching active conference.");
    if (s.auto) throw new ConferenceError(409,"This conference is controlled by the automated flow.");
    if (s.line !== line.number || s.callerId !== await callerIdFor(client,line,s.callerId)) throw new ConferenceError(409,"Line or caller ID has changed. End this conference.");
    await requireGeography(client);
    if (!rateAccepted(await rateFor(client,number,s.callerId,role==="lebanon"?"LB":"CA",role==="canada"),req.body?.confirmedRate)) throw new ConferenceError(409,"The call rate has not been accepted or has changed. Check the rate again.");
    if ([s.host.number,s.line,s.callerId,s.lebanon?.number,s.canada?.number].includes(number)) throw new ConferenceError(400,"Each participant must be a different number.");
    if (s[role]) throw new ConferenceError(409,"This participant slot is already used. End or disconnect it before retrying.");
    if (role === "canada" && s.canadianAttempts >= MAX_CANADIAN_ATTEMPTS) throw new ConferenceError(409,"Canadian call attempt limit reached. Start a new conference.");
    const status = await snapshot(client,s);
    if (!status.conference || !canDialNext(role,status.joined)) throw new ConferenceError(409,role === "canada" ? "Connect to Lebanon first." : "Answer your own phone first.");
    const remaining = Math.floor((s.started + MAX_SECONDS * 1000 - Date.now()) / 1000);
    if (remaining < 60) throw new ConferenceError(409,"Less than one minute remains in this conference.");
    s[role] = {number,unknown:true};
    if (role === "canada") s.canadianAttempts++;
    await store.save(s);
    try { const participant = await client.conferences(status.conference.sid).participants.create({
      from:s.callerId,to:number,label:role+"-"+randomUUID(),timeout:RING_SECONDS,timeLimit:remaining,
      earlyMedia:false,beep:"true",record:false,conferenceRecord:"do-not-record",maxParticipants:3,startConferenceOnEnter:true,endConferenceOnExit:false,
    });
    s[role] = {number,sid:participant.callSid};
    } catch (err) {
      const code = (err as {status?:number})?.status;
      if (code && code >= 400 && code < 500) { delete s[role]; await store.save(s); }
      throw err;
    }
    await store.save(s);
    return {session:publicSession(s)};
  });
}));

router.post(PATH + "/disconnect-canada", (req,res) => handle(req,res,async () => {
  const client = provider();
  return withLock(async store => {
    const s = await store.read();
    if (!s || s.id !== req.body?.sessionId || s.ended) throw new ConferenceError(409,"No matching active conference.");
    if (s.canada?.unknown) throw new ConferenceError(409,"Provider request was not confirmed. End the conference instead.");
    await stopLeg(client,s.canada);
    delete s.canada;
    if(s.auto) {s.auto.stage="paused";s.auto.digitApproved=false;delete s.auto.error;}
    await store.save(s);
    return {session:publicSession(s)};
  });
}));

router.post(PATH + "/end", (req,res) => handle(req,res,async () => {
  const client = provider();
  return withLock(async store => {
    const s = await store.read();
    if (!s || s.id !== req.body?.sessionId || s.ended) return {ended:true};
    const status = await snapshot(client,s);
    // Cancel pending legs explicitly as well as completing the conference.
    for (const role of ["canada","lebanon","host"] as const) await stopLeg(client,s[role]);
    if (status.conference) {
      const conference = await client.conferences(status.conference.sid).fetch();
      if (conference.status !== "completed") await client.conferences(conference.sid).update({status:"completed"});
    }
    if ([s.host,s.lebanon,s.canada].some(leg=>leg?.unknown))
      throw new ConferenceError(409,"A provider request was not confirmed. Known calls were stopped; reconcile the unconfirmed request in Twilio before restarting.");
    s.ended = true;
    await store.save(s);
    return {ended:true};
  });
}));

export default router;
