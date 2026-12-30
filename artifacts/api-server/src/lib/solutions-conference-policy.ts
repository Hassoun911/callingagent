// A deliberately narrow pilot: only the existing Solutions company/line.
export const SOLUTIONS_COMPANY_ID = 3;
export const SOLUTIONS_LINE_ID = 1;
export const MAX_SECONDS = 30 * 60;
export const RING_SECONDS = 25;
export const MAX_CANADIAN_ATTEMPTS = 3;

export type SecondCountry = "LB" | "CA" | "US";
export function parseSecondCountry(value:unknown):SecondCountry|null {
  if(value === undefined) return "LB";
  return value === "LB" || value === "CA" || value === "US" ? value : null;
}

export function isNorthAmericanTollFree(number: string): boolean {
  return /^\+1(?:800|833|844|855|866|877|888)[2-9]\d{6}$/.test(number);
}

export function normalizeConferencePhone(value: unknown, country: SecondCountry, allowTollFree = false): string | null {
  if (typeof value !== "string" || !/^[+\d\s().-]+$/.test(value)) return null;
  let number = value.trim().replace(/[\s().-]/g, "");
  if (country !== "LB" && /^\d{10}$/.test(number)) number = "+1" + number;
  if (country !== "LB" && /^1\d{10}$/.test(number)) number = "+" + number;
  if (country === "LB" && /^00961/.test(number)) number = "+" + number.slice(2);
  // Accept local Lebanese numbers with an optional national trunk zero as well
  // as full international numbers. Country/validity are checked using Basic Lookup.
  if (country === "LB") {
    if (/^0[1-9]\d{6,7}$/.test(number)) number = number.slice(1);
    if (/^[1-9]\d{6,7}$/.test(number)) number = "+961" + number;
    return /^\+961[1-9]\d{6,7}$/.test(number) ? number : null;
  }
  // Restrict the pilot to Canadian geographic area codes.
  if (!/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(number)) return null;
  // Toll-free prefixes are shared by Canada and the US; only allow them for the third leg.
  if (country === "CA" && isNorthAmericanTollFree(number)) return allowTollFree ? number : null;
  // US destinations must still pass authoritative Basic Lookup and USD rate checks.
  if(country === "US") return number;
  const prefix = number.slice(2, 5);
  const canadian = new Set("204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942".split(" "));
  return canadian.has(prefix) ? number : null;
}

export function hasConferenceAccess(role: string | undefined, companyId: number): boolean {
  return role === "super_admin" && companyId === SOLUTIONS_COMPANY_ID;
}
export const terminalCall = (status: string) =>
  ["completed", "failed", "busy", "no-answer", "canceled"].includes(status);

export function canDialNext(role: "lebanon" | "canada", joined: { host: boolean; lebanon: boolean; canada: boolean }): boolean {
  return joined.host && (role === "lebanon" ? !joined.lebanon : joined.lebanon && !joined.canada);
}

// Match the user's price acknowledgement against a fresh carrier quote.
export function rateAccepted(rate: number, confirmed: unknown): boolean {
  return typeof confirmed === "number" && Number.isFinite(confirmed) &&
    Number.isFinite(rate) && rate >= 0 && rate <= 0.50 && confirmed >= rate && confirmed <= 0.50;
}

// Twilio Voice uses the US permission/pricing region for United States/Canada.
// Canada remains restricted by our area-code allowlist and free Basic Lookup.
export function destinationCountryMatches(country: SecondCountry, lookupCountry: unknown, number?: string): boolean {
  if (country === "CA" && number && isNorthAmericanTollFree(number))
    return lookupCountry === "CA" || lookupCountry === "US";
  return lookupCountry === country;
}

export function pricingRegionMatches(country: SecondCountry, lookupCountry: unknown, pricingCountry: unknown, number?: string): boolean {
  if (country === "CA" && number && isNorthAmericanTollFree(number))
    return destinationCountryMatches(country, lookupCountry, number) && (pricingCountry === "CA" || pricingCountry === "US");
  return lookupCountry === country && (pricingCountry === country || (country === "CA" && pricingCountry === "US"));
}

// Release a finished callback only when all known legs are terminal and the
// provider reports no live conference or unresolved call reservation.
export function finishedConference(statuses: { host: string; lebanon: string; canada: string }, hasLiveConference: boolean, hasUnconfirmedLeg: boolean): boolean {
  return !hasLiveConference && !hasUnconfirmedLeg && terminalCall(statuses.host) &&
    [statuses.lebanon, statuses.canada].every(status => status === "not-called" || terminalCall(status));
}

export type AutoStage = "waiting-host" | "dialing-lebanon" | "waiting-lebanon" | "prompt-issued" | "returning" | "paused" | "dialing-canada" | "waiting-canada" | "connected" | "error";
export function distinctConferenceTargets(host: string, line: string, callerId: string, lebanon: string, canada: string): boolean {
  return host !== line && lebanon !== canada && ![host,line].includes(lebanon) && ![host,line,callerId].includes(canada);
}
// Never send a caller their own number as the displayed identity. The second
// participant can be the chosen ID, but the third call must use that authorized ID.
export function automaticLegCallerId(role:"lebanon"|"canada",destination:string,line:string,callerId:string):string {
  return role==="lebanon" && destination===callerId ? line : callerId;
}
export const PROMPT_GRACE_MS = 6000;
export const PROMPT_TIMEOUT_MS = 45000;
export function nextAutomaticAction(stage: AutoStage, joined: {host:boolean;lebanon:boolean;canada:boolean}, bothSince: number | undefined, now: number, digitApproved: boolean) {
  if (stage === "waiting-host" && joined.host) return "dial-lebanon";
  if (stage === "waiting-lebanon" && joined.host && joined.lebanon && !joined.canada && bothSince != null && now-bothSince >= PROMPT_GRACE_MS) return "prompt";
  if (stage === "returning" && joined.host && joined.lebanon && !joined.canada) return digitApproved ? "dial-canada" : "pause";
  return "wait";
}
export function digitAuthorizesThird(digit: unknown): boolean { return digit === "1"; }

export function normalizeCallerId(value:unknown):string|null {
  if(typeof value !== "string" || !/^[+\d\s().-]+$/.test(value)) return null;
  let number=value.trim().replace(/[\s().-]/g,"");
  if(/^\d{10}$/.test(number)) number="+1"+number;
  else if(/^1\d{10}$/.test(number)) number="+"+number;
  return /^\+[1-9]\d{7,14}$/.test(number) ? number : null;
}
type CallerSource = {phoneNumber?:unknown; accountSid?:unknown; capabilities?:{voice?:unknown}|null; friendlyName?:unknown};
export type CallerIdOption = {number:string; kind:"owned"|"verified"; label:string};
export function collectCallerIds(owned:CallerSource[],verified:CallerSource[],accountSid:string):CallerIdOption[] {
  const options=new Map<string,CallerIdOption>();
  for(const [kind,records] of [["owned",owned],["verified",verified]] as const) {
    for(const record of records) {
      const number=normalizeCallerId(record.phoneNumber);
      if(record.accountSid!==accountSid || (kind==="owned"&&record.capabilities?.voice!==true) || !number || number!==record.phoneNumber || options.has(number)) continue;
      const label=typeof record.friendlyName==="string" ? record.friendlyName.trim().slice(0,80) : "";
      options.set(number,{number,kind,label});
    }
  }
  return [...options.values()].sort((a,b)=>a.number.localeCompare(b.number));
}
