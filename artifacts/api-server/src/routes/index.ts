import { Router, type IRouter } from "express";
import healthRouter from "./health";
import planCatalogRouter from "./plan-catalog";
import stripeBillingRouter from "./stripe-billing";
import twilioReconciliationRouter from "./twilio-reconciliation";
import companyBillingOverviewRouter from "./company-billing-overview";
import authRouter from "./auth";
import companySignupRouter from "./company-signup";
import companyFullAccessRouter from "./company-full-access";
import phoneNumbersRouter from "./phone-numbers";
import contactsRouter from "./contacts";
import companiesRouter from "./companies";
import callLogsRouter, { emailRecordingRouter } from "./call-logs";
import bookingAiExtractRouter from "./booking-ai-extract";
import aiVoiceRouter from "./ai-voice";
import aiCreditsRouter from "./ai-credits";
import dashboardRouter from "./dashboard";
import costsRouter from "./costs";
import twilioWebhooksRouter from "./twilio-webhooks";
import telnyxVoiceWebhooksRouter from "./telnyx-voice-webhooks";
import telnyxCpsStatusRouter from "./telnyx-cps-status";
import telnyxSmsWebhooksRouter from "./telnyx-sms-webhooks";
import phoneRecBridgeRouter from "./phone-rec-bridge";
import watchesRouter from "./watches";
import smsRouter from "./sms";
import campaignsRouter from "./campaigns";
import extensionsRouter from "./extensions";
import companyCallOutRouter from "./company-call-out";
import solutionsConferenceRouter, { solutionsConferenceVoiceRouter } from "./solutions-conference";
import platformUsersRouter from "./platform-users";
import appointmentsRouter from "./appointments";
import companyAppointmentsRouter from "./company-appointments";
import companyEventsRouter from "./company-events";
import portalVisibilityRouter, { enforceCompanyPortalVisibility } from "./portal-visibility";
import marketIntelligenceRouter from "./market-intelligence";
import { routeAccessControl } from "../middleware/route-access";
import { aiCallFinalizer } from "../middleware/ai-call-finalizer";
import { aiDateContext } from "../middleware/ai-date-context";
import { companyAdminWhatsappSync } from "../middleware/company-admin-whatsapp";

const router: IRouter = Router();

// Public routes and Twilio callbacks remain outside the dashboard permission gate.
router.use(healthRouter);
router.use(planCatalogRouter);
router.use(stripeBillingRouter);
router.use(twilioReconciliationRouter);
router.use(authRouter);
router.use(companySignupRouter);
router.use(aiDateContext);
router.use(aiCallFinalizer);
router.use(phoneRecBridgeRouter);
router.use(solutionsConferenceVoiceRouter);
router.use(twilioWebhooksRouter);
router.use(telnyxVoiceWebhooksRouter);
router.use(telnyxCpsStatusRouter);
router.use(telnyxSmsWebhooksRouter);

router.use(emailRecordingRouter);

// Every dashboard/API route below is checked against the authenticated user's role.
router.use(marketIntelligenceRouter);
router.use(routeAccessControl);
router.use(companyAdminWhatsappSync);
router.use(portalVisibilityRouter);
router.use(enforceCompanyPortalVisibility);
router.use(companyEventsRouter);
router.use(platformUsersRouter);
router.use(phoneNumbersRouter);
router.use(contactsRouter);
router.use(companiesRouter);
router.use(callLogsRouter);
// Mount the corrected extraction handler before the legacy AI voice router.
router.use(bookingAiExtractRouter);
router.use(aiVoiceRouter);
router.use(aiCreditsRouter);
router.use(dashboardRouter);
router.use(costsRouter);
router.use(companyBillingOverviewRouter);
router.use(companyFullAccessRouter);
router.use(watchesRouter);
router.use(smsRouter);
router.use(campaignsRouter);
router.use(extensionsRouter);
router.use(companyCallOutRouter);
router.use(solutionsConferenceRouter);
// Company users must be scoped before the shared appointments router can handle the request.
router.use(companyAppointmentsRouter);
router.use(appointmentsRouter);

export default router;
