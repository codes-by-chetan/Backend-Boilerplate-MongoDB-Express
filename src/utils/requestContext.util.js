import { UAParser } from "ua-parser-js";

const VALID_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[a-f0-9:]+\])(?::\d{1,5})?$/i;

const getHeader = (headers, name) => {
    if (!headers || typeof headers !== "object") return "";
    const direct = headers[name];
    if (direct !== undefined && direct !== null) {
        return Array.isArray(direct) ? String(direct[0] ?? "") : String(direct);
    }
    const lowerTarget = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lowerTarget && v !== undefined && v !== null) {
            return Array.isArray(v) ? String(v[0] ?? "") : String(v);
        }
    }
    return "";
};

const normalizeOriginUrl = (rawValue) => {
    if (!rawValue || typeof rawValue !== "string") return "";
    const trimmed = rawValue.trim();
    if (!trimmed) return "";
    if (trimmed.toLowerCase() === "null") return "null";

    try {
        const parsed = new URL(trimmed);
        if (parsed.origin && parsed.origin !== "null") {
            return parsed.origin;
        }
    } catch {
        // Handle custom non-standard schemes (e.g. capacitor://localhost, app://client)
        if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s]+/i.test(trimmed)) {
            return trimmed.replace(/\/+$/, "");
        }
    }

    return "";
};

const resolveRequestScheme = (req, headers) => {
    const forwardedProto = getHeader(headers, "x-forwarded-proto")
        .split(",")[0]
        .trim()
        .toLowerCase();
    if (forwardedProto === "http" || forwardedProto === "https") {
        return forwardedProto;
    }

    const cfVisitor = getHeader(headers, "cf-visitor");
    if (cfVisitor) {
        try {
            const parsed = JSON.parse(cfVisitor);
            if (parsed?.scheme === "http" || parsed?.scheme === "https") {
                return parsed.scheme;
            }
        } catch {
            // Ignore malformed cf-visitor header
        }
    }

    if (req?.protocol === "http" || req?.protocol === "https") {
        return req.protocol;
    }

    if (req?.socket?.encrypted) {
        return "https";
    }

    return "http";
};

/**
 * Resolves the caller's origin accurately for both cross-origin and same-origin requests.
 *
 * Browsers omit the `Origin` header on same-origin GET/HEAD requests and navigations.
 * Resolution order:
 * 1. Explicit `Origin` header (when non-empty and not `"null"`)
 * 2. `Referer` / `Referrer` header origin
 * 3. `Sec-Fetch-Site: same-origin` paired with verified host + scheme (when enabled)
 * 4. Explicit `"null"` origin (sandboxed frames / file://) if present
 * 5. `fallback` (default `"Unknown"`)
 *
 * @param {import("express").Request|{ headers?: Object }} req
 * @param {{ allowSecFetchFallback?: boolean, fallback?: string|null }} [options]
 * @returns {string|null}
 */
export const resolveRequestOrigin = (req, options = {}) => {
    const { allowSecFetchFallback = true, fallback = "Unknown" } = options;
    if (!req || typeof req !== "object") return fallback;

    const headers = req.headers || {};

    // 1. Explicit Origin header
    const rawOrigin = getHeader(headers, "origin") || (typeof req.get === "function" ? req.get("origin") || "" : "");
    const normalizedExplicit = normalizeOriginUrl(rawOrigin);
    if (normalizedExplicit && normalizedExplicit !== "null") {
        return normalizedExplicit;
    }

    // 2. Referer / Referrer header fallback (standard on same-origin browser GET requests)
    const rawReferer = getHeader(headers, "referer") || getHeader(headers, "referrer");
    if (rawReferer) {
        const refererOrigin = normalizeOriginUrl(rawReferer);
        if (refererOrigin && refererOrigin !== "null") {
            return refererOrigin;
        }
    }

    // 3. Same-origin Fetch Metadata fallback (if Referer was suppressed by privacy settings/referrer policy)
    if (allowSecFetchFallback) {
        const secFetchSite = getHeader(headers, "sec-fetch-site").trim().toLowerCase();
        if (secFetchSite === "same-origin") {
            const rawHost =
                getHeader(headers, "x-forwarded-host").split(",")[0].trim() ||
                getHeader(headers, "host").trim() ||
                (typeof req.get === "function" ? String(req.get("host") || "").trim() : "");

            if (rawHost && VALID_HOST_RE.test(rawHost)) {
                const scheme = resolveRequestScheme(req, headers);
                return `${scheme}://${rawHost}`;
            }
        }
    }

    if (normalizedExplicit === "null") {
        return "null";
    }

    return fallback;
};

const formatConciseVersion = (version) => {
    if (!version || typeof version !== "string") return null;
    const cleaned = version.trim().replace(/(?:\.0)+$/, "");
    return cleaned || version.trim();
};

const CHROMIUM_BRAND_PRIORITY = [
    { pattern: /^brave$/i, name: "Brave" },
    { pattern: /^(?:microsoft\s+)?edge$/i, name: "Edge" },
    { pattern: /^opera(?:\s+gx)?$/i, name: "Opera" },
    { pattern: /^vivaldi$/i, name: "Vivaldi" },
    { pattern: /^arc$/i, name: "Arc" },
    { pattern: /^duckduckgo$/i, name: "DuckDuckGo" },
    { pattern: /^samsung\s+internet$/i, name: "Samsung Internet" },
    { pattern: /^yandex(?:\s+browser)?$/i, name: "Yandex" },
    { pattern: /^google\s+chrome$/i, name: "Chrome" },
    { pattern: /^chromium$/i, name: "Chromium" },
];

const parseSecChUa = (headerVal) => {
    if (!headerVal || typeof headerVal !== "string") return null;
    const brands = [];
    const entryRe = /"([^"]+)"\s*;\s*v="([^"]*)"/g;
    let match;
    while ((match = entryRe.exec(headerVal)) !== null) {
        const brand = match[1].trim();
        const version = match[2].trim();
        // Skip GREASE placeholder brands (e.g. "Not-A.Brand", "Not)A;Brand", "Not_A Brand")
        if (/not[^a-z0-9]*a[^a-z0-9]*brand/i.test(brand)) continue;
        brands.push({ brand, version });
    }
    if (brands.length === 0) return null;

    for (const rule of CHROMIUM_BRAND_PRIORITY) {
        const hit = brands.find((b) => rule.pattern.test(b.brand));
        if (hit) {
            return {
                name: rule.name,
                version: formatConciseVersion(hit.version),
            };
        }
    }

    return {
        name: brands[0].brand,
        version: formatConciseVersion(brands[0].version),
    };
};

const KNOWN_NON_BROWSER_CLIENTS = [
    { re: /\bRender\/([\w.-]+)/i, name: "Render Health Probe", device: "bot" },
    { re: /\bkube-probe\/([\w.-]+)/i, name: "kube-probe", device: "bot" },
    { re: /\bELB-HealthChecker\/([\w.-]+)/i, name: "ELB-HealthChecker", device: "bot" },
    { re: /\bGoogleHC\/([\w.-]+)/i, name: "GoogleHC", device: "bot" },
    { re: /\bUptimeRobot\/([\w.-]+)/i, name: "UptimeRobot", device: "bot" },
    { re: /\bGooglebot\/([\w.-]+)/i, name: "Googlebot", device: "bot" },
    { re: /\bBingbot\/([\w.-]+)/i, name: "Bingbot", device: "bot" },
    { re: /\bGPTBot\/([\w.-]+)/i, name: "GPTBot", device: "bot" },
    { re: /\bClaudeBot\/([\w.-]+)/i, name: "ClaudeBot", device: "bot" },
    { re: /\bPostmanRuntime\/([\w.-]+)/i, name: "Postman", device: "cli" },
    { re: /\bInsomnia\/([\w.-]+)/i, name: "Insomnia", device: "cli" },
    { re: /\bHTTPie\/([\w.-]+)/i, name: "HTTPie", device: "cli" },
    { re: /\bcurl\/([\w.-]+)/i, name: "curl", device: "cli" },
    { re: /\bWget\/([\w.-]+)/i, name: "Wget", device: "cli" },
    { re: /\baxios\/([\w.-]+)/i, name: "axios", device: "cli" },
    { re: /\bundici(?:\/([\w.-]+))?/i, name: "undici", device: "cli" },
    { re: /\bnode-fetch(?:\/([\w.-]+))?/i, name: "node-fetch", device: "cli" },
    { re: /^node$/i, name: "Node.js", device: "cli" },
    { re: /\bpython-requests\/([\w.-]+)/i, name: "python-requests", device: "cli" },
    { re: /\bpython-httpx\/([\w.-]+)/i, name: "httpx", device: "cli" },
    { re: /\bGo-http-client\/([\w.-]+)/i, name: "Go-http-client", device: "cli" },
    { re: /\bokhttp\/([\w.-]+)/i, name: "OkHttp", device: "cli" },
];

const NON_BROWSER_UA_RE = /(?:^|\b)(?:headless(?:chrome)?|puppeteer|playwright|selenium|phantomjs|curl|wget|postman(?:runtime)?|insomnia|httpie|axios|undici|node-fetch|python-requests|go-http-client|okhttp|render\/|kube-probe|elb-healthchecker|googlehc|uptimerobot|[a-z0-9-]*bot\b|crawler|spider)/i;

/**
 * Identifies the client browser (or bot/CLI tool), OS, and device type using both
 * User-Agent parsing (`ua-parser-js`) and Client Hints (`Sec-CH-UA` headers).
 *
 * @param {import("express").Request|Object} reqOrHeaders
 * @returns {{
 *   label: string,
 *   browser: string,
 *   browserVersion: string|null,
 *   os: string|null,
 *   osVersion: string|null,
 *   device: string,
 *   isBrowser: boolean,
 *   userAgent: string|null
 * }}
 */
export const parseClientBrowserInfo = (reqOrHeaders) => {
    const headers = reqOrHeaders?.headers ? reqOrHeaders.headers : reqOrHeaders || {};
    const userAgent = getHeader(headers, "user-agent").trim();
    const secChUa = getHeader(headers, "sec-ch-ua-full-version-list") || getHeader(headers, "sec-ch-ua");
    const secChPlatform = getHeader(headers, "sec-ch-ua-platform").replace(/^"|"$/g, "").trim();
    const secChMobile = getHeader(headers, "sec-ch-ua-mobile").trim();

    if (!userAgent && !secChUa) {
        return {
            label: "Unknown",
            browser: "Unknown",
            browserVersion: null,
            os: secChPlatform || null,
            osVersion: null,
            device: secChMobile === "?1" ? "mobile" : "unknown",
            isBrowser: false,
            userAgent: null,
        };
    }

    const chBrowser = parseSecChUa(secChUa);
    let uaResult = { browser: {}, os: {}, device: {} };
    if (userAgent) {
        try {
            uaResult = new UAParser(userAgent).getResult() || uaResult;
        } catch {
            // Ignore parser failure
        }
    }

    let browserName = uaResult.browser?.name || "";
    let browserVersion = formatConciseVersion(uaResult.browser?.version || uaResult.browser?.major);
    let deviceType =
        uaResult.device?.type ||
        (secChMobile === "?1" ? "mobile" : "");
    let isBrowser = Boolean(browserName) && !NON_BROWSER_UA_RE.test(userAgent);

    // Client Hints accurately distinguish Chromium forks (e.g. Brave spoofs Chrome UA)
    if (chBrowser?.name) {
        const isGenericUa =
            !browserName ||
            browserName === "Chrome" ||
            browserName === "Chromium" ||
            browserName === "WebKit";
        if (isGenericUa || chBrowser.name !== "Chrome") {
            browserName = chBrowser.name;
            browserVersion = chBrowser.version || browserVersion;
            isBrowser = !NON_BROWSER_UA_RE.test(userAgent);
        }
    }

    // Fallback to known CLI / SDK / Bot / Health Probe matchers when UAParser leaves browser empty
    if (!browserName && userAgent) {
        for (const client of KNOWN_NON_BROWSER_CLIENTS) {
            const m = userAgent.match(client.re);
            if (m) {
                browserName = client.name;
                browserVersion = formatConciseVersion(m[1]) || null;
                deviceType = client.device;
                isBrowser = false;
                break;
            }
        }
    }

    if (!browserName && userAgent) {
        const tokenMatch = userAgent.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/);
        if (tokenMatch) {
            browserName = tokenMatch[1];
            browserVersion = formatConciseVersion(tokenMatch[2]);
            deviceType = NON_BROWSER_UA_RE.test(userAgent) ? "bot" : "cli";
            isBrowser = false;
        } else {
            browserName = userAgent.slice(0, 40);
            deviceType = "unknown";
            isBrowser = false;
        }
    }

    if (!browserName) {
        browserName = "Unknown";
    }

    if (!deviceType) {
        if (NON_BROWSER_UA_RE.test(userAgent)) {
            deviceType = /\b(?:curl|wget|postman|insomnia|httpie|axios|undici|node)\b/i.test(userAgent)
                ? "cli"
                : "bot";
        } else if (isBrowser) {
            deviceType = "desktop";
        } else {
            deviceType = "unknown";
        }
    }

    const osName = uaResult.os?.name || (secChPlatform && secChPlatform !== "Unknown" ? secChPlatform : null);
    const osVersion = formatConciseVersion(uaResult.os?.version);
    const label = browserVersion ? `${browserName} ${browserVersion}` : browserName;

    return {
        label,
        browser: browserName,
        browserVersion: browserVersion || null,
        os: osName || null,
        osVersion: osVersion || null,
        device: deviceType,
        isBrowser,
        userAgent: userAgent || null,
    };
};

export default {
    resolveRequestOrigin,
    parseClientBrowserInfo,
};
