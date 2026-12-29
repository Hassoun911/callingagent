import { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, pool, phoneNumbersTable } from "@workspace/db";
import twilio from "twilio";
import {
  SOLUTIONS_COMPANY_ID, SOLUTIONS_LINE_ID, MAX_SECONDS, RING_SECONDS, MAX_CANADIAN_ATTEMPTS,
  normalizeConferencePhone, hasConferenceAccess, terminalCall, canDialNext, rateAccepted, pricingRegionMatches, finishedConference,
} from "../lib/solutions-conference-policy";

const router = Router();
const PATH = "/companies/:id/solutions-conference";
const enabled = () => process.env.SOLUTIONS_CONFERENCE_ENABLED !== "false";
type Role = "host" | "lebanon" | "canada";
type Leg = { number: string; sid?: string; unknown?: boolean };
type Session = {
  id: string; name: string; callerId: string; line: string; host: Leg;
  lebanon?: Leg; canada?: Leg; canadianAttempts: number; started: number; ended?: boolean;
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
async function requireGeography(client: Client) {
  const permissions = await geographyStatus(client);
  if (!permissions.canada || !permissions.lebanon)
    throw new ConferenceError(409, "Canada and Lebanon must have low-risk voice dialing enabled in the conference Twilio account.");
}
async function callerIdFor(client: Client, line: Awaited<ReturnType<typeof ownedLine>>, requested: unknown) {
  const owned = await client.incomingPhoneNumbers(line.twilioSid!).fetch();
  if (owned.phoneNumber !== line.number) throw new ConferenceError(409, "Twilio line ownership could not be verified.");
  const override = normalizeConferencePhone(requested, "CA");
  if (!override) throw new ConferenceError(400, "Enter the Canadian caller ID that you own.");
  const lookup = await client.lookups.v2.phoneNumbers(override).fetch();
  if (!lookup.valid || lookup.countryCode !== "CA") throw new ConferenceError(409, "The caller ID must be a valid Canadian number.");
  if (override === line.number) return line.number;
  const verified = await client.outgoingCallerIds.list({ phoneNumber: override, limit: 1 });
  if (!verified.some(item => item.phoneNumber === override))
    throw new ConferenceError(409, "The configured caller ID must first be verified with Twilio.");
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
    statuses: statuses ?? {host:"queued",lebanon:"not-called",canada:"not-called"}, canadianAttempts: s.canadianAttempts };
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
    const callerId = s?.callerId || "";
    if (!s || s.ended) return {callerId, line:line.number, session:null, enabled:enabled(), maxSeconds:MAX_SECONDS};
    const status = await snapshot(client,s);
    if (finishedConference(status.statuses, !!status.conference, [s.host,s.lebanon,s.canada].some(leg=>!!leg?.unknown))) {
      s.ended = true;
      await store.save(s);
      return {callerId:s.callerId,line:line.number,session:null,enabled:enabled(),maxSeconds:MAX_SECONDS};
    }
    return {callerId:s.callerId,line:s.line,session:publicSession(s,status.statuses),enabled:enabled(),maxSeconds:MAX_SECONDS};
  });
}));

async function rateFor(client: Client, number: string, from: string, country: "CA"|"LB") {
  // Basic Lookup is free (no paid Fields). Pricing returns US for Canadian
  // numbers, so independently verify the destination before allowing it.
  const lookup = await client.lookups.v2.phoneNumbers(number).fetch();
  if (!lookup.valid || lookup.countryCode !== country)
    throw new ConferenceError(409,"The destination is not a valid number in the selected country.");
  const rate = await client.pricing.v2.voice.numbers(number).fetch({originationNumber:from});
  const prices = rate.outboundCallPrices.filter(p=>p.currentPrice!=null).map(p=>Number(p.currentPrice)).filter(p=>Number.isFinite(p)&&p>=0);
  if (!pricingRegionMatches(country,lookup.countryCode,rate.isoCountry) || String(rate.priceUnit).toUpperCase() !== "USD" || !prices.length)
    throw new ConferenceError(409,"The destination country or USD rate could not be verified.");
  const perMinute = Math.max(...prices);
  if (perMinute > 0.50) throw new ConferenceError(409,"The destination exceeds the pilot rate limit of USD $0.50/minute.");
  return perMinute;
}

router.post(PATH + "/quote", (req,res) => handle(req,res,async () => {
  const country = req.body?.country;
  if (country !== "CA" && country !== "LB") throw new ConferenceError(400,"Choose Canada or Lebanon.");
  const number = normalizeConferencePhone(req.body?.number,country);
  if (!number) throw new ConferenceError(400,"Enter a valid destination.");
  const line = await ownedLine();
  const client = provider();
  const from = req.body?.host === true ? line.number : await callerIdFor(client,line,req.body?.callerId);
  return { number, perMinute:await rateFor(client,number,from,country), currency:"USD" };
}));

router.post(PATH + "/check-caller-id", (req,res) => handle(req,res,async () => {
  const line = await ownedLine();
  const client = provider();
  const callerId = await callerIdFor(client,line,req.body?.callerId);
  const permissions = await geographyStatus(client);
  return { verified:true, callerId, permissions };
}));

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
  const number = normalizeConferencePhone(req.body?.number,role === "lebanon" ? "LB" : "CA");
  if (!number) throw new ConferenceError(400,"Enter a valid number with the correct country code.");
  const line = await ownedLine();
  const client = provider();
  return withLock(async store => {
    const s = await store.read();
    if (!s || s.id !== req.body?.sessionId || s.ended || expired(s)) throw new ConferenceError(409,"No matching active conference.");
    if (s.line !== line.number || s.callerId !== await callerIdFor(client,line,s.callerId)) throw new ConferenceError(409,"Line or caller ID has changed. End this conference.");
    await requireGeography(client);
    if (!rateAccepted(await rateFor(client,number,s.callerId,role==="lebanon"?"LB":"CA"),req.body?.confirmedRate)) throw new ConferenceError(409,"The call rate has not been accepted or has changed. Check the rate again.");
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
