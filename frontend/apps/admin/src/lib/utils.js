import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

const INTERNAL_META_KEYS = new Set([
  "__v",
  "$__",
  "_doc",
  "_original",
  "_reqContext",
  "_omitted",
  "_truncated",
  "_confidential",
  "_fileResponse",
]);

/**
 * Recursively scans an object and discovers all fields containing [ENCRYPTED:enc:...] tokens,
 * returning their full dot-notation JSON paths and cipherText values as stored in the database.
 *
 * @param {Object} obj
 * @param {string} [prefix=""]
 * @returns {Array<{ fieldName: string, cipherText: string }>}
 */
export function findEncryptedFieldPaths(obj, prefix = "") {
  const items = [];
  if (!obj || typeof obj !== "object") return items;

  for (const [key, value] of Object.entries(obj)) {
    if (INTERNAL_META_KEYS.has(key)) continue;
    const currentPath = prefix
      ? (Array.isArray(obj) ? `${prefix}[${key}]` : `${prefix}.${key}`)
      : key;

    if (typeof value === "string") {
      if (value.includes("[ENCRYPTED:enc:") || value.includes("enc:")) {
        const isCookieField =
          key.toLowerCase() === "cookie" ||
          key.toLowerCase() === "cookie2" ||
          /(?:^|\.)cookie2?\[\d+\]$/i.test(currentPath);

        if (isCookieField) {
          const cookieParts = value.split(";").map((p) => p.trim());
          for (const part of cookieParts) {
            const eqIdx = part.indexOf("=");
            if (eqIdx <= 0) continue;
            const cookieName = part.slice(0, eqIdx).trim();
            const cookieVal = part.slice(eqIdx + 1).trim();
            const m = cookieVal.match(/(?:\[ENCRYPTED:)?(enc:[a-f0-9]+:[a-f0-9]+:[a-f0-9]+)\]?/);
            if (m && cookieName) {
              items.push({
                fieldName: `${currentPath}.${cookieName}`,
                cipherText: m[1],
              });
            }
          }
        } else {
          const regex = /(?:\[ENCRYPTED:)?(enc:[a-f0-9]+:[a-f0-9]+:[a-f0-9]+)\]?/g;
          const matches = [...value.matchAll(regex)];
          for (let i = 0; i < matches.length; i++) {
            const cipherText = matches[i][1];
            items.push({
              fieldName: matches.length > 1 ? `${currentPath}[${i}]` : currentPath,
              cipherText,
            });
          }
        }
      }
    } else if (typeof value === "object" && value !== null) {
      items.push(...findEncryptedFieldPaths(value, currentPath));
    }
  }

  return items;
}


const getHeaderCaseInsensitive = (headers, name) => {
  if (!headers || typeof headers !== "object") return "";
  if (headers[name] !== undefined && headers[name] !== null) {
    return Array.isArray(headers[name]) ? String(headers[name][0] ?? "") : String(headers[name]);
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v !== undefined && v !== null) {
      return Array.isArray(v) ? String(v[0] ?? "") : String(v);
    }
  }
  return "";
};

/**
 * Resolves the effective request origin from saved `origin` or header fallbacks
 * (Referer / Sec-Fetch-Site: same-origin + Host) for both live and legacy logs.
 */
export function extractRequestOrigin(record) {
  if (!record || typeof record !== "object") return "Unknown";
  const stored = typeof record.origin === "string" ? record.origin.trim() : "";
  if (stored && stored !== "Unknown" && stored !== "Direct/Unknown" && stored !== "null") {
    return stored;
  }

  const headers = record.requestHeaders;
  if (headers && typeof headers === "object") {
    const rawOrigin = getHeaderCaseInsensitive(headers, "origin").trim();
    if (rawOrigin && rawOrigin !== "null") {
      try {
        return new URL(rawOrigin).origin || rawOrigin;
      } catch {
        return rawOrigin;
      }
    }

    const rawReferer = (
      getHeaderCaseInsensitive(headers, "referer") ||
      getHeaderCaseInsensitive(headers, "referrer")
    ).trim();
    if (rawReferer) {
      try {
        const parsed = new URL(rawReferer);
        if (parsed.origin && parsed.origin !== "null") return parsed.origin;
      } catch {
        // Ignore malformed referer
      }
    }

    const secFetchSite = getHeaderCaseInsensitive(headers, "sec-fetch-site").trim().toLowerCase();
    if (secFetchSite === "same-origin") {
      const host = (
        getHeaderCaseInsensitive(headers, "x-forwarded-host").split(",")[0] ||
        getHeaderCaseInsensitive(headers, "host")
      ).trim();
      if (host) {
        let proto = getHeaderCaseInsensitive(headers, "x-forwarded-proto").split(",")[0].trim().toLowerCase();
        if (proto !== "http" && proto !== "https") {
          const cfVisitor = getHeaderCaseInsensitive(headers, "cf-visitor");
          try {
            const parsedCf = cfVisitor ? JSON.parse(cfVisitor) : null;
            if (parsedCf?.scheme === "http" || parsedCf?.scheme === "https") {
              proto = parsedCf.scheme;
            }
          } catch {
            // ignore
          }
        }
        if (proto !== "http" && proto !== "https") {
          proto = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::|$)/i.test(host) ? "http" : "https";
        }
        return `${proto}://${host}`;
      }
    }
  }

  return stored || "Unknown";
}

const cleanVersion = (v) => (v ? String(v).trim().replace(/(?:\.0)+$/, "") : null);

const parseClientHintsBrand = (secChUa) => {
  if (!secChUa || typeof secChUa !== "string") return null;
  const brands = [];
  const re = /"([^"]+)"\s*;\s*v="([^"]*)"/g;
  let m;
  while ((m = re.exec(secChUa)) !== null) {
    const brand = m[1].trim();
    if (/not[^a-z0-9]*a[^a-z0-9]*brand/i.test(brand)) continue;
    brands.push({ brand, version: cleanVersion(m[2]) });
  }
  if (!brands.length) return null;

  const priority = [
    [/^brave$/i, "Brave"],
    [/^(?:microsoft\s+)?edge$/i, "Edge"],
    [/^opera(?:\s+gx)?$/i, "Opera"],
    [/^vivaldi$/i, "Vivaldi"],
    [/^arc$/i, "Arc"],
    [/^duckduckgo$/i, "DuckDuckGo"],
    [/^samsung\s+internet$/i, "Samsung Internet"],
    [/^google\s+chrome$/i, "Chrome"],
    [/^chromium$/i, "Chromium"],
  ];
  for (const [pattern, name] of priority) {
    const found = brands.find((b) => pattern.test(b.brand));
    if (found) return { name, version: found.version };
  }
  return { name: brands[0].brand, version: brands[0].version };
};

/**
 * Extracts structured browser/client info from persisted `clientInfo`/`browser` fields
 * or parses `sec-ch-ua` + `user-agent` headers for legacy/archive logs.
 */
export function extractRequestBrowser(record) {
  if (!record || typeof record !== "object") {
    return { label: "Unknown", browser: "Unknown", os: null, device: "unknown", subtitle: "", userAgent: "" };
  }

  const headers = record.requestHeaders || {};
  const userAgent =
    (typeof record.userAgent === "string" && record.userAgent !== "Unknown" ? record.userAgent : "") ||
    getHeaderCaseInsensitive(headers, "user-agent");

  const ci = record.clientInfo && typeof record.clientInfo === "object" ? record.clientInfo : null;
  if (ci?.browser || record.browser) {
    const browser = ci?.browser || record.browser;
    const version = cleanVersion(ci?.browserVersion);
    const label = record.browser || (version ? `${browser} ${version}` : browser);
    const osText = [ci?.os, cleanVersion(ci?.osVersion)].filter(Boolean).join(" ");
    const subtitleParts = [osText, ci?.device && ci.device !== "unknown" ? ci.device : ""].filter(Boolean);
    return {
      label,
      browser,
      browserVersion: version,
      os: ci?.os || null,
      device: ci?.device || "unknown",
      isBrowser: Boolean(ci?.isBrowser),
      subtitle: subtitleParts.join(" • "),
      userAgent,
    };
  }

  const secChUa =
    getHeaderCaseInsensitive(headers, "sec-ch-ua-full-version-list") ||
    getHeaderCaseInsensitive(headers, "sec-ch-ua");
  const secChPlatform = getHeaderCaseInsensitive(headers, "sec-ch-ua-platform").replace(/^"|"$/g, "").trim();
  const secChMobile = getHeaderCaseInsensitive(headers, "sec-ch-ua-mobile").trim();

  let browser = "";
  let version = null;
  let device = secChMobile === "?1" ? "mobile" : "";
  let isBrowser = true;

  if (/HeadlessChrome\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/HeadlessChrome\/([\w.-]+)/i);
    browser = "Chrome Headless";
    version = cleanVersion(m?.[1]);
    device = "bot";
    isBrowser = false;
  } else if (/Edg(?:A|iOS)?\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/Edg(?:A|iOS)?\/([\w.-]+)/i);
    browser = "Edge";
    version = cleanVersion(m?.[1]);
  } else if (/OPR\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/OPR\/([\w.-]+)/i);
    browser = "Opera";
    version = cleanVersion(m?.[1]);
  } else if (/Firefox\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/Firefox\/([\w.-]+)/i);
    browser = "Firefox";
    version = cleanVersion(m?.[1]);
  } else if (/FxiOS\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/FxiOS\/([\w.-]+)/i);
    browser = "Firefox";
    version = cleanVersion(m?.[1]);
    device = "mobile";
  } else if (/CriOS\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/CriOS\/([\w.-]+)/i);
    browser = "Chrome";
    version = cleanVersion(m?.[1]);
    device = "mobile";
  } else if (/Chrome\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/Chrome\/([\w.-]+)/i);
    browser = "Chrome";
    version = cleanVersion(m?.[1]);
  } else if (/Safari\/([\w.-]+)/i.test(userAgent) && /Version\/([\w.-]+)/i.test(userAgent)) {
    const m = userAgent.match(/Version\/([\w.-]+)/i);
    const isMobile = /Mobile|iPhone|iPad|iPod/i.test(userAgent);
    browser = isMobile ? "Mobile Safari" : "Safari";
    version = cleanVersion(m?.[1]);
    if (isMobile) device = "mobile";
  } else {
    const nonBrowsers = [
      [/\bRender\/([\w.-]+)/i, "Render Health Probe", "bot"],
      [/\bGooglebot\/([\w.-]+)/i, "Googlebot", "bot"],
      [/\bBingbot\/([\w.-]+)/i, "Bingbot", "bot"],
      [/\bPostmanRuntime\/([\w.-]+)/i, "Postman", "cli"],
      [/\bcurl\/([\w.-]+)/i, "curl", "cli"],
      [/\baxios\/([\w.-]+)/i, "axios", "cli"],
      [/\bpython-requests\/([\w.-]+)/i, "python-requests", "cli"],
      [/\bGo-http-client\/([\w.-]+)/i, "Go-http-client", "cli"],
      [/^node$/i, "Node.js", "cli"],
    ];
    for (const [re, name, dev] of nonBrowsers) {
      const m = userAgent.match(re);
      if (m) {
        browser = name;
        version = cleanVersion(m[1]);
        device = dev;
        isBrowser = false;
        break;
      }
    }
    if (!browser && /AppleWebKit\/([\w.-]+)/i.test(userAgent)) {
      const m = userAgent.match(/AppleWebKit\/([\w.-]+)/i);
      browser = "WebKit";
      version = cleanVersion(m?.[1]);
      isBrowser = false;
    } else if (!browser && userAgent) {
      const tok = userAgent.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/);
      if (tok) {
        browser = tok[1];
        version = cleanVersion(tok[2]);
        device = /bot|crawler|spider/i.test(userAgent) ? "bot" : "cli";
        isBrowser = false;
      }
    }
  }

  const chBrand = parseClientHintsBrand(secChUa);
  if (chBrand?.name && (isBrowser || !browser)) {
    if (!browser || browser === "Chrome" || browser === "Chromium" || chBrand.name !== "Chrome") {
      browser = chBrand.name;
      version = chBrand.version || version;
    }
  }

  if (!browser) {
    browser = "Unknown";
    isBrowser = false;
  }

  let os = secChPlatform && secChPlatform !== "Unknown" ? secChPlatform : null;
  if (!os && userAgent) {
    if (/Windows NT/i.test(userAgent)) os = "Windows";
    else if (/iPhone|iPad|iPod/i.test(userAgent)) os = "iOS";
    else if (/Android/i.test(userAgent)) os = "Android";
    else if (/Mac OS X|Macintosh/i.test(userAgent)) os = "macOS";
    else if (/Linux/i.test(userAgent)) os = "Linux";
  }

  if (!device) {
    if (/iPad|Tablet/i.test(userAgent)) device = "tablet";
    else if (/Mobile|iPhone|Android/i.test(userAgent)) device = "mobile";
    else if (isBrowser) device = "desktop";
    else device = "unknown";
  }

  const label = version ? `${browser} ${version}` : browser;
  const subtitle = [os, device !== "unknown" ? device : ""].filter(Boolean).join(" • ");

  return {
    label,
    browser,
    browserVersion: version,
    os,
    device,
    isBrowser,
    subtitle,
    userAgent,
  };
}

/**
 * Formats request processing duration (`durationMs` / `responseTime` / `duration`)
 * with latency tier styling for Request Logs, Archives, and Live Stream views.
 */
export function formatRequestDuration(record) {
  if (!record || typeof record !== "object") {
    return { ms: null, label: "—", badgeClass: "text-muted-foreground border-border bg-muted/40" };
  }
  const raw = record.durationMs ?? record.responseTime ?? record.duration;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ms: null, label: "—", badgeClass: "text-muted-foreground border-border bg-muted/40" };
  }
  const ms = Math.max(0, Math.round(raw));
  const label = ms >= 1000 ? `${ms.toLocaleString()} ms (${(ms / 1000).toFixed(2)}s)` : `${ms} ms`;
  const shortLabel = `${ms.toLocaleString()} ms`;
  let badgeClass = "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
  if (ms >= 1500) {
    badgeClass = "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400";
  } else if (ms >= 300) {
    badgeClass = "border-amber-500/35 bg-amber-500/10 text-amber-600 dark:text-amber-400";
  }
  return { ms, label, shortLabel, badgeClass };
}

const SUSPICIOUS_REASON_META = {
  env_honeypot_probe: {
    label: ".env Honeypot Probe",
    shortLabel: ".env Trap",
    description: "Probed exposed .env secrets and received the decoy honeypot response.",
  },
  exploit_probe: {
    label: "Exploit / CMS Probe",
    shortLabel: "Exploit Probe",
    description: "Targeted known CMS, framework, config, backup, or admin exploit paths.",
  },
  traversal_probe: {
    label: "Path Traversal Probe",
    shortLabel: "Traversal",
    description: "Attempted directory traversal (../) or null-byte path escape sequence.",
  },
  dotfile_probe: {
    label: "Hidden Dotfile Probe",
    shortLabel: "Dotfile Probe",
    description: "Probed hidden VCS or credential dotfiles such as .git, .aws, or .ssh.",
  },
  restricted_static_path: {
    label: "Restricted Path Probe",
    shortLabel: "Restricted Path",
    description: "Attempted to access blocked server logs, screenshots, or legacy dumps.",
  },
  restricted_extension_probe: {
    label: "Sensitive Extension Probe",
    shortLabel: "Blocked Ext",
    description: "Probed restricted script, database, backup, key, or config extension.",
  },
  scanner_throttled: {
    label: "Rate-Limited Scanner",
    shortLabel: "Jailed Scanner",
    description: "Exceeded suspicious probe threshold and was temporarily jailed (429).",
  },
};

const safeDecodeCandidate = (rawPath) => {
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

const UI_ENV_PROBE_RE = /^(?:.*\/)?\.env(?:\.[a-z0-9._-]+|~)?\/?$/i;
const UI_DANGEROUS_EXT_RE = /(?:\.(?:php\d*|phtml|phar|asp|aspx|jsp|jspx|cgi|pl|py|rb|sh|bash|sql|sqlite|db|bak|old|orig|save|swp|swo|log|ini|yml|yaml|toml|pem|key|crt|p12|pfx|jks|kdbx|dist|lock|env)|~)$/i;
const UI_ROOT_RESTRICTED_RE = /^\/(?:logs(?:\/|$)|screenshots(?:\/|$)|(?:admin\/)?index\.legacy\.html$|[^/]+\.legacy\.html$)/i;
const UI_EXPLOIT_PATH_RE = /(?:^|\/)(?:\.git(?:\/|$|-)|\.svn(?:\/|$)|\.hg(?:\/|$)|\.aws(?:\/|$)|\.ssh(?:\/|$)|\.docker(?:\/|$)|\.kube(?:\/|$)|\.vscode(?:\/|$)|\.idea(?:\/|$)|wp-admin(?:\/|$)|wp-content(?:\/|$)|wp-includes(?:\/|$)|wp-login(?:\.php)?(?:\/|$)|wp-config(?:\.php)?|wp-conf(?:\.php)?|xmlrpc\.php|wlwmanifest\.xml|wordpress(?:\/|$)|phpmyadmin(?:\/|$)|adminer(?:\/|$)|cgi-bin(?:\/|$)|actuator(?:\/|$)|_debugbar(?:\/|$)|telescope(?:\/|$)|server-status(?:\/|$)|server-info(?:\/|$)|phpinfo(?:\.php)?|error_log|debug\.log|npm-debug\.log|randkeyword|ioxi-o|adminfuns|storage\/logs(?:\/|$)|config\.(?:js|json)$|alembic\.ini$|composer\.(?:json|lock)$|package(?:-lock)?\.json$|yarn\.lock$|pnpm-lock\.yaml$|Dockerfile$|docker-compose(?:\.[^/]+)?$|etc\/(?:passwd|shadow|dovecot)|(?:backup|dump)\.(?:sql|zip|tar|gz|tgz|bak|7z|rar)(?:\.gz)?$)/i;

function inferSuspiciousReasonFromPath(rawUrl) {
  const rawPath = String(rawUrl || "").split("?")[0];
  const decodedPath = safeDecodeCandidate(rawPath);
  for (const candidate of [rawPath, decodedPath]) {
    if (!candidate) continue;
    const norm = candidate.replace(/\\/g, "/");
    const hasDot = norm.split("/").some((seg) => seg.startsWith(".") && seg !== ".well-known");
    if (hasDot && UI_ENV_PROBE_RE.test(norm)) return "env_honeypot_probe";
    if (candidate.includes("\0") || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(candidate)) return "traversal_probe";
    if (hasDot) return "dotfile_probe";
    if (UI_ROOT_RESTRICTED_RE.test(candidate)) return "restricted_static_path";
    if (UI_EXPLOIT_PATH_RE.test(candidate)) return "exploit_probe";
    if (!candidate.startsWith("/api/") && UI_DANGEROUS_EXT_RE.test(candidate)) return "restricted_extension_probe";
  }
  return null;
}

/**
 * Resolves security threat metadata for any logged, streamed, or archived request record.
 */
export function classifySuspiciousRecord(record) {
  if (!record || typeof record !== "object") {
    return { isSuspicious: false, reason: null, label: "", shortLabel: "", description: "", rateLimited: false, strikeCount: null };
  }
  const url = record.requestUrl || record.path || record.url || "";
  const inferredReason = inferSuspiciousReasonFromPath(url);
  const explicitFlag = Boolean(record.isSuspicious || record.suspiciousReason);
  const isSuspicious = explicitFlag || Boolean(inferredReason);

  if (!isSuspicious) {
    return { isSuspicious: false, reason: null, label: "", shortLabel: "", description: "", rateLimited: false, strikeCount: null };
  }

  const reason = record.suspiciousReason || inferredReason || "suspicious_probe";
  const meta = SUSPICIOUS_REASON_META[reason] || {
    label: record.suspiciousLabel || String(reason).replace(/_/g, " "),
    shortLabel: "Suspicious",
    description: "Flagged by security shield heuristics as automated scanner or probe traffic.",
  };
  const status = Number(record.responseStatus ?? record.statusCode ?? 0);
  const rateLimited = Boolean(record.suspiciousDetails?.rateLimited || status === 429);
  const strikeCount =
    typeof record.suspiciousDetails?.strikeCount === "number"
      ? record.suspiciousDetails.strikeCount
      : null;

  return {
    isSuspicious: true,
    reason,
    label: meta.label,
    shortLabel: meta.shortLabel,
    description: meta.description,
    rateLimited,
    strikeCount,
  };
}
