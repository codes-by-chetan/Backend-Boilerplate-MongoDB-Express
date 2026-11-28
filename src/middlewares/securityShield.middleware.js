import logger from "../config/logger.config.js";
import getIpDetails from "../utils/getIpDetails.js";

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

const ROOT_RESTRICTED_RE =
    /^\/(?:logs(?:\/|$)|screenshots(?:\/|$)|(?:admin\/)?index\.legacy\.html$|[^/]+\.legacy\.html$)/i;

const EXPLOIT_PATH_RE =
    /(?:^|\/)(?:\.git(?:\/|$|-)|\.svn(?:\/|$)|\.hg(?:\/|$)|\.aws(?:\/|$)|\.ssh(?:\/|$)|\.docker(?:\/|$)|\.kube(?:\/|$)|\.vscode(?:\/|$)|\.idea(?:\/|$)|wp-admin(?:\/|$)|wp-content(?:\/|$)|wp-includes(?:\/|$)|wp-login(?:\.php)?(?:\/|$)|wp-config(?:\.php)?|wp-conf(?:\.php)?|xmlrpc\.php|wlwmanifest\.xml|wordpress(?:\/|$)|phpmyadmin(?:\/|$)|adminer(?:\/|$)|cgi-bin(?:\/|$)|actuator(?:\/|$)|_debugbar(?:\/|$)|telescope(?:\/|$)|server-status(?:\/|$)|server-info(?:\/|$)|phpinfo(?:\.php)?|error_log|debug\.log|npm-debug\.log|randkeyword|ioxi-o|adminfuns|storage\/logs(?:\/|$)|config\.(?:js|json)$|alembic\.ini$|composer\.(?:json|lock)$|package(?:-lock)?\.json$|yarn\.lock$|pnpm-lock\.yaml$|Dockerfile$|docker-compose(?:\.[^/]+)?$|etc\/(?:passwd|shadow|dovecot)|(?:backup|dump)\.(?:sql|zip|tar|gz|tgz|bak|7z|rar)(?:\.gz)?$)/i;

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

    return (req, res, next) => {
        const now = Date.now();
        const clientIp = getIpDetails(req).clientIp || req.ip || "unknown";
        const tracker = ipTrackers.get(clientIp);

        // Enforce active temporary scanner jail first (avoid wasting DB/parser resources)
        if (tracker?.blockedUntil && tracker.blockedUntil > now) {
            const retryAfterSec = Math.max(1, Math.ceil((tracker.blockedUntil - now) / 1000));
            req.skipDbRequestLog = true;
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

        const reason = classifySuspiciousRequest(req.originalUrl || req.url || req.path);
        if (!reason) {
            return next();
        }

        // Record scanner activity for repeat-probe auto-throttling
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
            const retryAfterSec = Math.max(1, Math.ceil(banDurationMs / 1000));
            res.setHeader("Retry-After", String(retryAfterSec));
            return res.status(429).json({
                statusCode: 429,
                data: null,
                message: "Too many suspicious requests detected. Access temporarily restricted.",
                success: false,
            });
        }

        ipTrackers.set(clientIp, current);
        return res.status(404).type("text/plain").send("Not Found");
    };
};

const securityShieldMiddleware = createSecurityShieldMiddleware();

export default securityShieldMiddleware;
