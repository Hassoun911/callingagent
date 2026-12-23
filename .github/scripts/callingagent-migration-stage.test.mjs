import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMigrationStage, isMigrationStageRequestAllowed } from "../../artifacts/api-server/src/lib/migration-stage.ts";

const stage = () => ({
  CALLINGAGENT_MIGRATION_MODE: "isolated",
  DATABASE_URL: "postgresql://callingagent_stage:synthetic-db-password@callingagent-stage-db:5432/callingagent_stage",
  APP_URL: "https://callingagent-stage.invalid",
  ADMIN_USERNAME: "callingagent-stage",
  ADMIN_PASSWORD: "stage-only-01234567890123456789012345",
  AI_INTEGRATIONS_OPENAI_API_KEY: "callingagent-ovh-offline-placeholder",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
});

test("production behavior is unchanged unless isolated mode is explicitly enabled", () => {
  assert.equal(validateMigrationStage({ TWILIO_AUTH_TOKEN: "example-prod-value" }), false);
  assert.throws(() => validateMigrationStage({ CALLINGAGENT_MIGRATION_MODE: "typo" }));
  assert.throws(() => validateMigrationStage({ CALLINGAGENT_MIGRATION_MODE: "" }));
});
test("isolated mode accepts only the synthetic service/database target", () => {
  assert.equal(validateMigrationStage(stage()), true);
  for (const DATABASE_URL of [
    "postgresql://callingagent_stage:password@live-db:5432/callingagent_stage",
    "postgresql://callingagent_stage:password@callingagent-stage-db:5432/production",
    "postgresql://callingagent_stage:password@callingagent-stage-db:5432/callingagent_stage?host=other",
    "postgresql://prod_admin:password@callingagent-stage-db:5432/callingagent_stage",
  ]) assert.throws(() => validateMigrationStage({ ...stage(), DATABASE_URL }));
  assert.throws(() => validateMigrationStage({ ...stage(), APP_URL: "https://callingagent.ca" }));
  assert.throws(() => validateMigrationStage({ ...stage(), ADMIN_PASSWORD: "admin" }));
});
test("real provider credentials/feature settings cannot be inherited", () => {
  for (const key of ["TWILIO_AUTH_TOKEN", "TELNYX_API_KEY", "TELNYX_RECOVER_ORDER_ID", "SMTP_PASS",
    "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "PHONE_REC_INTEGRATION_KEY", "RECORDING_LINK_SECRET",
    "CALLINGAGENT_STRIPE_SECRET_KEY", "CALLINGAGENT_STRIPE_CHECKOUT_ENABLED", "CALLINGAGENT_INBOUND_AI_RESERVATIONS_ENABLED"]) {
    assert.throws(() => validateMigrationStage({ ...stage(), [key]: "do-not-disclose" }),
      (error) => error.message.includes(key) && !error.message.includes("do-not-disclose"));
  }
  assert.throws(() => validateMigrationStage({ ...stage(), AI_INTEGRATIONS_OPENAI_API_KEY: "live" }));
  assert.throws(() => validateMigrationStage({ ...stage(), AI_INTEGRATIONS_OPENAI_BASE_URL: "https://api.example.com/v1" }));
});
test("isolated app allows only website, liveness, public catalog and synthetic login/logout", () => {
  for (const [method,path] of [["GET","/"],["HEAD","/assets/test.js"],["GET","/api/healthz"],
    ["GET","/api/public-plans"],["GET","/api/auth/user"],["POST","/api/login"],["POST","/api/logout"]]) {
    assert.equal(isMigrationStageRequestAllowed(method,path),true);
  }
  for (const [method,path] of [["POST","/api/twilio/voice"],["POST","/api/telnyx/voice"],
    ["POST","/api/billing/stripe-webhook"],["POST","/api/campaigns/1/start"],["GET","/api/billing/readiness"],
    ["GET","/API/email-recordings/1"],["GET","/api/phone-rec/status"],["POST","/api/launch-interest"],
    ["PATCH","/api/phone-numbers/1"],["DELETE","/api/phone-rec/rules"],["POST","/other"],
    ["OPTIONS","/api/twilio/voice"]]) {
    assert.equal(isMigrationStageRequestAllowed(method,path),false);
  }
});
