import express from "express";
import cors from "cors";
import cookieparser from "cookie-parser";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import swaggerSpec from "./config/swagger.config.js";
import middlewares from "./middlewares/index.js";
import ApiResponse from "./utils/ApiResponse.js";
import logger from "./config/logger.config.js";
import config from "./config/env.config.js";
import controllers from "./controllers/index.js";
import mainRouter from "./routes/index.js";
import path from "path";
import { fileURLToPath } from "url";

const app = express();

// Determine allowed CORS origins
const allowedOrigins = config.cors.origin === "*"
    ? true
    : (config.cors.origin?.split(",").map((o) => o.trim()) || [
          "http://localhost:3000",
          "http://localhost:5173",
          "http://localhost:4200",
      ]);

const corsConfig = cors({
    origin: allowedOrigins,
    credentials: true,
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CLOUDFLARE_CIDRS = [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
];

const TRUSTED_PROXY_RANGES = ["loopback", "linklocal", "uniquelocal", ...CLOUDFLARE_CIDRS];

const isStaticOrDotfilePath = (reqPath) => {
    if (!reqPath) return false;
    if (path.extname(reqPath)) return true;
    return reqPath.split("/").some((segment) => segment.startsWith(".") && segment !== ".well-known");
};

const trustProxy =
    process.env.TRUST_PROXY !== undefined
        ? process.env.TRUST_PROXY === "true"
            ? TRUSTED_PROXY_RANGES
            : process.env.TRUST_PROXY === "false"
              ? false
              : Number(process.env.TRUST_PROXY) || TRUSTED_PROXY_RANGES
        : config.env === "production"
          ? TRUSTED_PROXY_RANGES
          : ["loopback", "linklocal", "uniquelocal"];

app.set("trust proxy", trustProxy);
app.disable("x-powered-by");

// Enterprise HTTP Security Headers via Helmet + Permissions-Policy
app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: ["'self'", "'unsafe-inline'"],
                styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
                fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
                imgSrc: ["'self'", "data:", "blob:", "https:"],
                connectSrc: ["'self'", "ws:", "wss:", "http:", "https:"],
            },
        },
        crossOriginEmbedderPolicy: false,
    })
);
app.use((req, res, next) => {
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
});

// Core Logging, Request Shield & Parsing Middlewares
app.use(logger.requestLogger);
app.use(cookieparser());
app.use(middlewares.requestLoggerMiddleware);
// Public `.env` decoy route (serves anti-scanner text message before dotfile blocking)
app.use(middlewares.envDecoyMiddleware);
app.use(middlewares.securityShieldMiddleware);
app.use(corsConfig);
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));
app.use(middlewares.sanitizeInputs);

// Admin Legacy Redirect - seamlessly redirect legacy log-viewer.html to in-app /admin/log-viewer
app.get("/admin/log-viewer.html", (req, res) => {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    res.redirect(301, `/admin/log-viewer${qs}`);
});

// Direct Browser Unlock Link - Immediately unlocks account in DB when link is opened and redirects to /admin?unlocked=true
app.get("/admin/unlock-account", controllers.authController.unlockAccount);

// Admin SPA Fallback - Serve index.html for all /admin and /admin/* routes except static files or dotfiles
app.get(/^\/admin(\/.*)?$/, (req, res, next) => {
    if (isStaticOrDotfilePath(req.path)) {
        return next();
    }
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.sendFile(path.join(__dirname, "../public/admin/index.html"));
});

// Static files (dotfiles explicitly denied as defense-in-depth; file metadata captured for RequestLog)
app.use(
    express.static(path.join(__dirname, "../public"), {
        dotfiles: "deny",
        setHeaders(res, filePath, stat) {
            res.locals.__fileLogMeta = {
                filePath,
                stat,
                deliveryMethod: "static",
            };
            if (filePath.endsWith(".html")) {
                res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
                res.setHeader("Pragma", "no-cache");
                res.setHeader("Expires", "0");
            }
        },
    })
);

// Root route / Health check
app.get("/", (req, res) => {
    const response = new ApiResponse(
        200,
        {
            status: "healthy",
            uptime: process.uptime(),
            timestamp: new Date().toISOString(),
        },
        "API Boilerplate service is running."
    );
    res.status(200).json(response);
});

// Explicit lightweight health/ping endpoint
app.get("/health", (req, res) => {
    res.status(200).json({
        status: "healthy",
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
    });
});

// Interactive OpenAPI / Swagger Documentation
app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
        customCss: ".swagger-ui .topbar { display: none }",
        customSiteTitle: "Enterprise API Documentation",
    })
);

// API Routes
app.use("/api", mainRouter);

// Unmatched route handler (prevents raw Express HTML reflecting probe paths)
app.use((req, res) => {
    if (req.originalUrl && req.originalUrl.startsWith("/api")) {
        return res.status(404).json(new ApiResponse(404, null, "API endpoint not found"));
    }
    return res.status(404).type("text/plain").send("Not Found");
});

// Centralized error handling
app.use(middlewares.errorHandler);

export default app;
