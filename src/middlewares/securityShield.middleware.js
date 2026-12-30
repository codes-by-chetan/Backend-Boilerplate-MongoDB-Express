import logger from "../config/logger.config.js";
import getIpDetails from "../utils/getIpDetails.js";
import { parseClientBrowserInfo } from "../utils/requestContext.util.js";

const SCANNER_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const SCANNER_BAN_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_SCANNER_THRESHOLD = 15;
const MAX_TRACKED_IPS = 10000;

/**
 * Decodes up to two URI-encoding passes safely so double-encoded probes like
 * `/%2eenv` or `/%2f%2eaws%2fcredentials` are normalized before pattern matching.
 */
const safeDecodePath = (rawPath) => {
    let current = String(rawPath || "").split("?")[0];
    for (let i = 0; i < 2; i += 1) {
        try {
            const decoded = decodeURIComponent(current);
            if (decoded === current) break;
            current = decoded;
        } catch {
            break;
        }
    }
    return current;
};

/**
 * Checks whether any path segment begins with a dot (except `.well-known`).
 */
export const hasHiddenDotSegment = (pathname) => {
    if (!pathname) return false;
    const normalized = String(pathname).replace(/\\/g, "/");
    return normalized
        .split("/")
        .some((segment) => segment.startsWith(".") && segment !== ".well-known");
};

const DANGEROUS_EXTENSION_RE =
    /(?:\.(?:php\d*|phtml|phar|asp|aspx|jsp|jspx|cgi|pl|py|rb|sh|bash|sql|sqlite|db|bak|old|orig|save|swp|swo|log|ini|yml|yaml|toml|pem|key|crt|p12|pfx|jks|kdbx|dist|lock|env)|~)$/i;

const ENV_PROBE_SEGMENT_RE =
    /^(?:.*\/)?\.env(?:\.[a-z0-9._-]+|~)?\/?$/i;

const ROOT_RESTRICTED_RE =
    /^\/(?:logs(?:\/|$)|screenshots(?:\/|$)|(?:admin\/)?index\.legacy\.html$|[^/]+\.legacy\.html$)/i;

const EXPLOIT_PATH_RE =
    /(?:^|\/)(?:\.git(?:\/|$|-)|\.svn(?:\/|$)|\.hg(?:\/|$)|\.aws(?:\/|$)|\.ssh(?:\/|$)|\.docker(?:\/|$)|\.kube(?:\/|$)|\.vscode(?:\/|$)|\.idea(?:\/|$)|wp-admin(?:\/|$)|wp-content(?:\/|$)|wp-includes(?:\/|$)|wp-login(?:\.php)?(?:\/|$)|wp-config(?:\.php)?|wp-conf(?:\.php)?|xmlrpc\.php|wlwmanifest\.xml|wordpress(?:\/|$)|phpmyadmin(?:\/|$)|adminer(?:\/|$)|cgi-bin(?:\/|$)|actuator(?:\/|$)|_debugbar(?:\/|$)|telescope(?:\/|$)|server-status(?:\/|$)|server-info(?:\/|$)|phpinfo(?:\.php)?|error_log|debug\.log|npm-debug\.log|randkeyword|ioxi-o|adminfuns|storage\/logs(?:\/|$)|config\.(?:js|json)$|alembic\.ini$|composer\.(?:json|lock)$|package(?:-lock)?\.json$|yarn\.lock$|pnpm-lock\.yaml$|Dockerfile$|docker-compose(?:\.[^/]+)?$|etc\/(?:passwd|shadow|dovecot)|(?:backup|dump)\.(?:sql|zip|tar|gz|tgz|bak|7z|rar)(?:\.gz)?$)/i;

const HIDDEN_DOT_OR_ENCODED_RE =
    /(?:^|[\\/]|%2f)(?:\.|%2e)(?!well-known(?:[\\/?#]|$))[^?#]*/i;

const TRAVERSAL_QUERY_RE =
    /(?:^|[\\/]|%2f)(?:\.\.|%2e%2e)(?:[\\/]|%2f|$)|%00/i;

const ENV_PROBE_QUERY_RE =
    /(?:^|[\\/]|%2f)(?:\.|%2e)env(?:(?:\.[a-z0-9._-]+|~)?\/?(?:\?|$))/i;

export const SUSPICIOUS_REASON_LABELS = {
    env_honeypot_probe: ".env Honeypot Probe",
    dotfile_probe: "Hidden Dotfile Probe",
    traversal_probe: "Path Traversal Probe",
    restricted_static_path: "Restricted Path Probe",
    exploit_probe: "Exploit / CMS Probe",
    restricted_extension_probe: "Sensitive File Extension Probe",
    scanner_throttled: "Rate-Limited Scanner",
};

export const getSuspiciousReasonLabel = (reason) => {
    if (!reason) return "Suspicious Probe";
    return SUSPICIOUS_REASON_LABELS[reason] || String(reason).replace(/_/g, " ");
};

/**
 * Checks whether a request targets `/.env` or a common scanner variant
 * (`/.env.local`, `/.env.production`, `/.env.backup`, `/config/.env.swp`, `/%2eenv`, etc.).
 */
export const isEnvProbePath = (rawUrl) => {
    const rawPath = String(rawUrl || "").split("?")[0];
    const decodedPath = safeDecodePath(rawPath);

    for (const candidate of [rawPath, decodedPath]) {
        if (!candidate) continue;
        const normalized = candidate.replace(/\\/g, "/");
        if (hasHiddenDotSegment(normalized) && ENV_PROBE_SEGMENT_RE.test(normalized)) {
            return true;
        }
    }

    return false;
};

const sanitizeReflectedField = (value, maxLength = 180) =>
    String(value || "unknown")
        .replace(/[\r\n\x00-\x1f\x7f]/g, " ")
        .trim()
        .slice(0, maxLength) || "unknown";

/**
 * Builds the plain-text decoy payload served to automated vulnerability scanners
 * and credential hunters probing `/.env` and `.env.*` endpoints.
 */
export const buildEnvDecoyPayload = (req, { rateLimited = false, retryAfterSec = 0, hitCount = 1 } = {}) => {
    const clientIp = sanitizeReflectedField(getIpDetails(req).clientIp || req?.ip || "unknown", 96);
    const targetPath = sanitizeReflectedField(req?.originalUrl || req?.url || "/.env", 160);
    const rawUserAgent = sanitizeReflectedField(req?.headers?.["user-agent"] || "unknown", 180);
    const browserLabel = sanitizeReflectedField(parseClientBrowserInfo(req).label || "Unknown", 80);
    const timestamp = new Date().toISOString();

    const throttleNotice = rateLimited
        ? [
              `# [RATE LIMITED] Congratulations clown — ${hitCount} junk probes logged from your IP.`,
              `# Retry-After: ${retryAfterSec}s (still nothing here except disappointment).`,
              "",
          ]
        : [];

    return [
        ...throttleNotice,
        "====================================================================",
        "  NICE TRY, PARASITE. GET THE HELL OFF MY SITE.",
        "====================================================================",
        "",
        "Oh look, another bottom-feeding script-kiddie scraping /.env, /.env.local,",
        "/.env.production, /.env.backup, /.env.swp, and /wp-admin like a trained monkey.",
        "",
        "Spoiler alert, genius: there are ZERO secrets waiting for your trash bot here.",
        "Stop leeching off other developers' servers, get out of your rented penny VPS,",
        "and go build something of your own for once in your miserable life.",
        "",
        "# Captured Request Telemetry (say cheese to our admin Request Logs):",
        `ABUSER_IP=${clientIp}`,
        `PROBED_ROUTE=${targetPath}`,
        `SPOOFED_CLIENT=${browserLabel}`,
        `USER_AGENT="${rawUserAgent}"`,
        `STRIKE_COUNT=${hitCount}`,
        `CAPTURED_AT=${timestamp}`,
        "",
        "# Exclusive credentials leaked just for you, loser:",
        'APP_ENV="go_fuck_yourself_scanner"',
        'AWS_ACCESS_KEY_ID="AKIA-NICE-TRY-DIPSHIT-0000"',
        'AWS_SECRET_ACCESS_KEY="stop_begging_for_credentials_and_get_a_real_job"',
        'DATABASE_URL="mongodb+srv://pathetic_bot:cry_about_it@127.0.0.1:27017/empty_void"',
        'STRIPE_SECRET_KEY="sk_live_zero_rupees_zero_dollars_keep_dreaming"',
        'ADMIN_MASTER_KEY="haha_you_really_thought_it_would_be_this_easy"',
        'MESSAGE_FOR_OPERATOR="Yes, your bot hit a honeypot and logged your IP. Pack it up."',
        "",
    ].join("\n");
};

/**
 * Evaluates whether a request path looks like an automated vulnerability probe,
 * secret/dotfile scan, CMS exploit attempt, or blocked legacy/static exposure.
 */
export const classifySuspiciousRequest = (rawUrl) => {
    const rawPath = String(rawUrl || "").split("?")[0];
    const decodedPath = safeDecodePath(rawPath);

    for (const candidate of [rawPath, decodedPath]) {
        if (!candidate) continue;

        // Null-byte or path traversal segments
        if (candidate.includes("\0") || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(candidate)) {
            return "traversal_probe";
        }

        // Hidden dotfile probes such as /.env, /admin/.env, /.git/HEAD, /%2eenv
        if (hasHiddenDotSegment(candidate)) {
            return "dotfile_probe";
        }

        // Top-level sensitive directories (/logs/*, /screenshots/*, *.legacy.html)
        if (ROOT_RESTRICTED_RE.test(candidate)) {
            return "restricted_static_path";
        }

        // Known CMS / PHP / framework / backup / config exploit patterns
        if (EXPLOIT_PATH_RE.test(candidate)) {
            return "exploit_probe";
        }

        // Block dangerous script/key/dump extensions outside API JSON endpoints
        if (!candidate.startsWith("/api/") && DANGEROUS_EXTENSION_RE.test(candidate)) {
            return "restricted_extension_probe";
        }
    }

    return null;
};

/**
 * Classifies any security probe path into a canonical reason string
 * (prioritizing `.env` honeypot probes before general dotfile/exploit checks).
 */
export const classifySecurityThreat = (rawUrl) => {
    if (isEnvProbePath(rawUrl)) {
        return "env_honeypot_probe";
    }
    return classifySuspiciousRequest(rawUrl);
};

/**
 * Enriches a persisted or archived request log record with canonical suspicious
 * metadata so both newly logged events and legacy records surface consistently.
 */
export const annotateSuspiciousLogRecord = (record) => {
    if (!record || typeof record !== "object") return record;
    const rawUrl = record.requestUrl || record.path || record.url || "";
    const inferredReason = classifySecurityThreat(rawUrl);
    const hasExplicitFlag = Boolean(record.isSuspicious || record.suspiciousReason);
    const isSuspicious = hasExplicitFlag || Boolean(inferredReason);

    if (!isSuspicious) {
        return {
            ...record,
            isSuspicious: false,
            suspiciousReason: null,
            suspiciousLabel: null,
        };
    }

    const suspiciousReason = record.suspiciousReason || inferredReason || "suspicious_probe";
    const suspiciousLabel = getSuspiciousReasonLabel(suspiciousReason);
    const suspiciousDetails = record.suspiciousDetails || {
        reason: suspiciousReason,
        label: suspiciousLabel,
        category: suspiciousReason === "env_honeypot_probe" ? "env_honeypot" : "security_shield",
        rateLimited: Number(record.responseStatus || record.statusCode) === 429,
        inferredFromPath: !hasExplicitFlag,
    };

    return {
        ...record,
        isSuspicious: true,
        suspiciousReason,
        suspiciousLabel,
        suspiciousDetails,
    };
};

/**
 * Builds a MongoDB filter matching both newly flagged logs (`isSuspicious: true`)
 * and historical logs whose URL matches scanner/exploit probe rules.
 */
export const buildSuspiciousRequestQuery = (reason = "") => {
    const cleanReason = String(reason || "").trim();
    if (cleanReason) {
        const legacyMap = {
            env_honeypot_probe: { requestUrl: ENV_PROBE_QUERY_RE },
            dotfile_probe: { requestUrl: HIDDEN_DOT_OR_ENCODED_RE },
            traversal_probe: { requestUrl: TRAVERSAL_QUERY_RE },
            restricted_static_path: { requestUrl: ROOT_RESTRICTED_RE },
            exploit_probe: { requestUrl: EXPLOIT_PATH_RE },
            restricted_extension_probe: {
                $and: [
                    { requestUrl: { $not: /^\/api\//i } },
                    { requestUrl: DANGEROUS_EXTENSION_RE },
                ],
            },
            scanner_throttled: { responseStatus: 429, requestUrl: HIDDEN_DOT_OR_ENCODED_RE },
        };

        const legacyClause = legacyMap[cleanReason];
        if (legacyClause) {
            return {
                $or: [{ suspiciousReason: cleanReason }, legacyClause],
            };
        }
        return { suspiciousReason: cleanReason };
    }

    return {
        $or: [
            { isSuspicious: true },
            { suspiciousReason: { $exists: true, $ne: null } },
            { requestUrl: ENV_PROBE_QUERY_RE },
            { requestUrl: HIDDEN_DOT_OR_ENCODED_RE },
            { requestUrl: TRAVERSAL_QUERY_RE },
            { requestUrl: ROOT_RESTRICTED_RE },
            { requestUrl: EXPLOIT_PATH_RE },
            {
                $and: [
                    { requestUrl: { $not: /^\/api\//i } },
                    { requestUrl: DANGEROUS_EXTENSION_RE },
                ],
            },
        ],
    };
};

/**
 * Creates a request shield middleware that short-circuits vulnerability scanners,
 * secret/dotfile probes, path traversal attempts, and exposed static directories,
 * and temporarily rate-limits abusive scanner IPs.
 */
export const createSecurityShieldMiddleware = ({
    threshold = DEFAULT_SCANNER_THRESHOLD,
    windowMs = SCANNER_WINDOW_MS,
    banDurationMs = SCANNER_BAN_DURATION_MS,
} = {}) => {
    const ipTrackers = new Map();

    const pruneExpired = (now = Date.now()) => {
        for (const [ip, record] of ipTrackers.entries()) {
            const isBanExpired = !record.blockedUntil || record.blockedUntil <= now;
            const isWindowExpired = now - record.firstHitAt > windowMs;
            if (isBanExpired && isWindowExpired) {
                ipTrackers.delete(ip);
            }
        }
    };

    const reaper = setInterval(() => pruneExpired(), SCANNER_WINDOW_MS);
    if (reaper.unref) reaper.unref();

    /**
     * Records a suspicious probe hit for `clientIp` and reports whether the IP is
     * currently jailed or just crossed `threshold`.
     */
    const evaluateStrike = (req, reason) => {
        const now = Date.now();
        const clientIp = getIpDetails(req).clientIp || req.ip || "unknown";
        const tracker = ipTrackers.get(clientIp);

        if (tracker?.blockedUntil && tracker.blockedUntil > now) {
            return {
                blocked: true,
                newlyBanned: false,
                hitCount: tracker.count,
                retryAfterSec: Math.max(1, Math.ceil((tracker.blockedUntil - now) / 1000)),
                clientIp,
            };
        }

        if (tracker?.blockedUntil && tracker.blockedUntil <= now) {
            ipTrackers.delete(clientIp);
        }

        let current = ipTrackers.get(clientIp);
        if (!current || now - current.firstHitAt > windowMs) {
            if (!current && ipTrackers.size >= MAX_TRACKED_IPS) {
                pruneExpired(now);
                if (ipTrackers.size >= MAX_TRACKED_IPS) {
                    const oldestKey = ipTrackers.keys().next().value;
                    if (oldestKey) ipTrackers.delete(oldestKey);
                }
            }
            current = { count: 1, firstHitAt: now, blockedUntil: null };
        } else {
            current.count += 1;
        }

        if (current.count >= threshold) {
            current.blockedUntil = now + banDurationMs;
            ipTrackers.set(clientIp, current);
            logger.logMessage(
                "warn",
                `[SECURITY_SHIELD] Temporarily throttled scanner IP ${clientIp} after ${current.count} suspicious probes (latest: ${reason} -> ${req.originalUrl || req.path})`,
                "SERVER"
            );
            return {
                blocked: true,
                newlyBanned: true,
                hitCount: current.count,
                retryAfterSec: Math.max(1, Math.ceil(banDurationMs / 1000)),
                clientIp,
            };
        }

        ipTrackers.set(clientIp, current);
        return {
            blocked: false,
            newlyBanned: false,
            hitCount: current.count,
            retryAfterSec: 0,
            clientIp,
        };
    };

    const middleware = (req, res, next) => {
        const now = Date.now();
        const clientIp = getIpDetails(req).clientIp || req.ip || "unknown";
        const tracker = ipTrackers.get(clientIp);
        const targetUrl = req.originalUrl || req.url || req.path;

        // Enforce active temporary scanner jail first (avoid wasting DB/parser resources)
        if (tracker?.blockedUntil && tracker.blockedUntil > now) {
            const retryAfterSec = Math.max(1, Math.ceil((tracker.blockedUntil - now) / 1000));
            const reason = classifySecurityThreat(targetUrl) || "scanner_throttled";
            req.skipDbRequestLog = true;
            req.suspiciousActivity = {
                isSuspicious: true,
                reason,
                category: "security_shield",
                rateLimited: true,
                strikeCount: tracker.count,
                targetPath: targetUrl,
            };
            res.setHeader("Retry-After", String(retryAfterSec));
            return res.status(429).json({
                statusCode: 429,
                data: null,
                message: "Too many suspicious requests detected. Access temporarily restricted.",
                success: false,
            });
        } else if (tracker?.blockedUntil && tracker.blockedUntil <= now) {
            ipTrackers.delete(clientIp);
        }

        const reason = classifySuspiciousRequest(targetUrl);
        if (!reason) {
            return next();
        }

        const strike = evaluateStrike(req, reason);
        req.suspiciousActivity = {
            isSuspicious: true,
            reason,
            category: "security_shield",
            rateLimited: strike.blocked,
            strikeCount: strike.hitCount,
            targetPath: targetUrl,
        };

        if (strike.blocked) {
            res.setHeader("Retry-After", String(strike.retryAfterSec));
            return res.status(429).json({
                statusCode: 429,
                data: null,
                message: "Too many suspicious requests detected. Access temporarily restricted.",
                success: false,
            });
        }

        return res.status(404).type("text/plain").send("Not Found");
    };

    /**
     * Public `/.env` decoy handler sharing scanner strike tracking while always
     * returning the plain-text counter-message to anyone probing `.env` paths.
     */
    middleware.handleEnvDecoy = (req, res, next) => {
        const targetUrl = req.originalUrl || req.url || req.path;
        if (!isEnvProbePath(targetUrl)) {
            return next();
        }

        const strike = evaluateStrike(req, "env_honeypot_probe");
        req.suspiciousActivity = {
            isSuspicious: true,
            reason: "env_honeypot_probe",
            category: "env_honeypot",
            rateLimited: strike.blocked,
            strikeCount: strike.hitCount,
            targetPath: targetUrl,
        };
        if (strike.blocked && !strike.newlyBanned) {
            req.skipDbRequestLog = true;
        }

        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Expires", "0");

        if (strike.blocked) {
            res.setHeader("Retry-After", String(strike.retryAfterSec));
        }

        const payload = buildEnvDecoyPayload(req, {
            rateLimited: strike.blocked,
            retryAfterSec: strike.retryAfterSec,
            hitCount: strike.hitCount,
        });

        return res.status(strike.blocked ? 429 : 200).send(payload);
    };

    return middleware;
};

const securityShieldMiddleware = createSecurityShieldMiddleware();

export const envDecoyMiddleware = securityShieldMiddleware.handleEnvDecoy;

export default securityShieldMiddleware;
