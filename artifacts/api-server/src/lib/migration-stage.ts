/**
 * Explicit, fail-closed isolated migration mode.
 * Production behavior is unchanged when CALLINGAGENT_MIGRATION_MODE is unset.
 * This is a second line of defence, not a replacement for a private, egress-
 * denied test network and a synthetic database without customer records.
 */
type Env = Record<string, string | undefined>;
const MODE = "CALLINGAGENT_MIGRATION_MODE";
const PLACEHOLDER_KEY = "callingagent-ovh-offline-placeholder";
const PLACEHOLDER_URL = "http://127.0.0.1:9/v1";

export function validateMigrationStage(env: Env): boolean {
  const mode = env[MODE];
  if (mode === undefined) return false;
  if (mode !== "isolated") throw new Error("Invalid CallingAgent migration mode");

  const providerKey = /^(?:TWILIO_|TELNYX_|SMTP_|OPENAI_|ELEVENLABS_|RESEND_|REPLIT_|REPL_ID$|ISSUER_URL$|RECORDING_LINK_SECRET$|PHONE_REC_INTEGRATION_KEY$|CALLINGAGENT_|AI_INTEGRATIONS_)/;
  const allowed = new Set([MODE, "AI_INTEGRATIONS_OPENAI_API_KEY", "AI_INTEGRATIONS_OPENAI_BASE_URL"]);
  for (const key of Object.keys(env)) {
    if (!allowed.has(key) && providerKey.test(key) && env[key]?.trim()) {
      // Never log a credential or connection string.
      throw new Error("Forbidden provider configuration in isolated migration: " + key);
    }
  }
  if (env.AI_INTEGRATIONS_OPENAI_API_KEY !== PLACEHOLDER_KEY ||
      env.AI_INTEGRATIONS_OPENAI_BASE_URL !== PLACEHOLDER_URL) {
    throw new Error("Isolated migration requires the non-routable AI placeholder");
  }
  if (env.APP_URL !== "https://callingagent-stage.invalid") {
    throw new Error("Isolated migration requires the non-public staging origin");
  }
  if (env.ADMIN_USERNAME !== "callingagent-stage" ||
      !env.ADMIN_PASSWORD?.startsWith("stage-only-") || env.ADMIN_PASSWORD.length < 32) {
    throw new Error("Isolated migration requires synthetic admin credentials");
  }

  let dbUrl: URL;
  try { dbUrl = new URL(env.DATABASE_URL || ""); }
  catch { throw new Error("Invalid isolated migration database URL"); }
  if (!["postgres:", "postgresql:"].includes(dbUrl.protocol) ||
      dbUrl.hostname !== "callingagent-stage-db" ||
      (dbUrl.port || "5432") !== "5432" ||
      dbUrl.username !== "callingagent_stage" ||
      !dbUrl.password || dbUrl.pathname !== "/callingagent_stage" ||
      dbUrl.search || dbUrl.hash) {
    throw new Error("Isolated migration database is not the dedicated synthetic target");
  }
  return true;
}

export function isMigrationStageRequestAllowed(method: string, path: string): boolean {
  const verb = method.toUpperCase();
  const route = path.toLowerCase();
  const read = verb === "GET" || verb === "HEAD";
  if (route === "/api" || route.startsWith("/api/")) {
    if (read) return ["/api/healthz", "/api/auth/user", "/api/public-plans"].includes(route);
    return verb === "POST" && ["/api/login", "/api/logout"].includes(route);
  }
  // Read-only frontend/assets; unauthorised API paths never reach a handler.
  return read;
}

export const migrationStage = validateMigrationStage(process.env);
