import { createHmac, timingSafeEqual } from "node:crypto";

const TTL_SECONDS = 7 * 24 * 60 * 60;
function secret(): string | undefined {
  // Dedicated key preferred; existing server-only carrier credentials allow rollout
  // without changing production configuration. Never use a public identifier.
  return process.env.RECORDING_LINK_SECRET || process.env.TELNYX_API_KEY || process.env.TWILIO_AUTH_TOKEN;
}
function mac(key: string, id: number, expires: number): string {
  return createHmac("sha256", key).update(`callingagent:email-recording:v1:${id}:${expires}`).digest("hex");
}
export function emailRecordingUrl(origin: string, id: number, now = Date.now()): string | null {
  const key = secret();
  if (!key || !Number.isSafeInteger(id) || id <= 0) return null;
  const url = new URL(origin);
  if (url.protocol !== "https:") return null;
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  return `${url.origin}/api/email-recordings/${id}?expires=${expires}&sig=${mac(key, id, expires)}`;
}
export function validEmailRecordingLink(id: number, expires: unknown, sig: unknown, now = Date.now()): boolean {
  const key = secret();
  if (!key || !Number.isSafeInteger(id) || id <= 0 || typeof expires !== "string" || !/^\d{1,12}$/.test(expires) || typeof sig !== "string" || !/^[a-f0-9]{64}$/.test(sig)) return false;
  const deadline = Number(expires);
  const current = Math.floor(now / 1000);
  if (deadline <= current || deadline > current + TTL_SECONDS) return false;
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(mac(key, id, deadline), "hex"));
}
