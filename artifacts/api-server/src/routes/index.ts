import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter, { requireAuth } from "./auth";
import publicRouter from "./public";
import propertiesRouter from "./properties";
import peopleRouter from "./people";
import leadsRouter from "./leads";
import opsRouter from "./ops";
import adminRouter from "./admin";
import adminPortalRouter from "./admin-portal";
import dashboardRouter from "./dashboard";
import storageRouter from "./storage";
import collaborationRouter from "./collaboration";
import multiAgentRouter from "./multi-agent";
import housekeepingRouter from "./housekeeping";
import importsRouter from "./imports";
import reviewsRouter from "./reviews";
import rentalProfileRouter from "./rental-profile";
import rentalApplicationsRouter from "./rental-applications";
import propertyAlertsRouter from "./property-alerts";
import agencySettingsRouter from "./agency-settings";
import shareRouter from "./share";
import publicationSyncRouter from "./publication-sync";
import passkeysRouter from "./passkeys";
import agentSalesRouter from "./agent-sales";
import agentSearchAlertsRouter from "./agent-search-alerts";
import agentNetworkRouter from "./agent-network";
import whatsappAgentBotRouter from "./whatsapp-agent-bot";
import saleConfirmationsRouter from "./sale-confirmations";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(passkeysRouter);
// Storage reads are public for published listing media, while upload URL
// requests validate the bearer session inside the route.
router.use(storageRouter);
// Public routes — no auth required
router.use(publicRouter);
router.use(rentalProfileRouter);
router.use(rentalApplicationsRouter);
router.use(propertyAlertsRouter);
router.use(reviewsRouter);
router.use(saleConfirmationsRouter);
// Crawler-facing public share pages and generated social preview images.
router.use(shareRouter);
// Signed server-to-server publication requests from the development Office
// app are handled before the normal user-authenticated business routes.
router.use(publicationSyncRouter);
router.use(whatsappAgentBotRouter);
// All business routes below require a logged-in user.
router.use(requireAuth);
router.use(agentSearchAlertsRouter);
router.use(agentNetworkRouter);
router.use(agentSalesRouter);
router.use(agencySettingsRouter);
router.use(multiAgentRouter);
router.use(housekeepingRouter);
router.use(importsRouter);
router.use(propertiesRouter);
router.use(collaborationRouter);
router.use(peopleRouter);
router.use(leadsRouter);
router.use(opsRouter);
router.use(adminRouter);
router.use(adminPortalRouter);
router.use(dashboardRouter);

export default router;
