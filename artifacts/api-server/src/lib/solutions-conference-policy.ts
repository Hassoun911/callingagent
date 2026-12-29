// A deliberately narrow pilot: only the existing Solutions company/line.
export const SOLUTIONS_COMPANY_ID = 3;
export const SOLUTIONS_LINE_ID = 1;
export const MAX_SECONDS = 30 * 60;
export const RING_SECONDS = 25;
export const MAX_CANADIAN_ATTEMPTS = 3;

export function normalizeConferencePhone(value: unknown, country: "CA" | "LB"): string | null {
  if (typeof value !== "string" || !/^[+\d\s().-]+$/.test(value)) return null;
  let number = value.trim().replace(/[\s().-]/g, "");
  if (country === "CA" && /^\d{10}$/.test(number)) number = "+1" + number;
  if (country === "CA" && /^1\d{10}$/.test(number)) number = "+" + number;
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
export function pricingRegionMatches(country: "CA" | "LB", lookupCountry: unknown, pricingCountry: unknown): boolean {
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
  return host !== line && lebanon !== canada && ![host,line,callerId].includes(lebanon) && ![host,line,callerId].includes(canada);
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
