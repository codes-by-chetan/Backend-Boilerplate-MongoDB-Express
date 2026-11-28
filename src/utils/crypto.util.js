import crypto from "crypto";

const SENSITIVE_KEYS = new Set([
    "password",
    "oldpassword",
    "newpassword",
    "confirmpassword",
    "currentpassword",
    "passcode",
    "passphrase",
    "refreshtoken",
    "accesstoken",
    "customertoken",
    "idtoken",
    "token",
    "secret",
    "apikey",
    "privatekey",
    "authorization",
    "cookie",
    "setcookie",
    "jwt",
    "csrf",
    "xsrf",
    "cfclearance",
    "cfbm",
    "cfchl",
    "cfruid",
    "cfduid",
    "cfuvid",
    "phpsessid",
    "jsessionid",
    "aspsessionid",
    "aspnetsessionid",
    "connectsid",
    "sessid",
    "datadome",
    "awswaf",
    "twofactorsecret",
    "twofactorrecoverycodes",
    "creditcard",
    "cvv",
    "ssn",
]);

const SENSITIVE_COOKIE_EXACT = new Set([
    // Cloudflare & WAF / anti-bot / challenge cookies
    "cf_clearance",
    "__cf_bm",
    "cf_bm",
    "__cfruid",
    "__cfduid",
    "_cfuvid",
    "cf_ob_info",
    "cf_use_ob",
    "datadome",
    "_abck",
    "bm_sz",
    "bm_sv",
    "bm_mi",
    "ak_bmsc",
    "reese84",
    "aws-waf-token",
    "awswaf",
    "awsalb",
    "awsalbcors",
    "awsalbauthnonce",
    "_px",
    "_px2",
    "_px3",
    "_pxvid",
    "_pxhd",
    "pxcts",
    "_hcc",
    "_grecaptcha",
    // Session, identity, auth, & CSRF cookies
    "phpsessid",
    "jsessionid",
    "connect.sid",
    "sid",
    "sess",
    "sessid",
    "session",
    "sessionid",
    "session_id",
    "hsid",
    "ssid",
    "sapisid",
    "apisid",
    "sidcc",
    "psid",
    "osid",
    "lsid",
    "1psid",
    "3psid",
    "1psidts",
    "3psidts",
    "1psidcc",
    "3psidcc",
    "nid",
    "gaps",
    "uniqueuser",
    "uid",
    "userid",
    "user_id",
    "jwt",
    "bearer",
    "auth",
    "auth0",
    "aspxauth",
    ".aspxauth",
    "csrf",
    "xsrf",
    "_csrf",
    "_xsrf",
    "csrftoken",
    "xsrftoken",
    "csrf-token",
    "xsrf-token",
    "csrf_token",
    "xsrf_token",
    "authenticity_token",
    "remember",
    "remember_me",
    "rememberme",
    "remember_token",
    "logged_in",
    "loggedin",
    "__client_uat",
    "_gh_sess",
]);

const SENSITIVE_COOKIE_PREFIXES = [
    "__secure-",
    "__host-",
    "cf_chl_",
    "aspsessionid",
    "asp.net_sessionid",
    "incap_ses_",
    "visid_incap_",
    "nlbi_",
    "wordpress_logged_in_",
    "wordpress_sec_",
    "wp-postpass_",
    "wp_woocommerce_session_",
    "next-auth.",
    "authjs.",
    "__clerk_",
    "remember_web_",
    "auth0",
];

const SENSITIVE_COOKIE_REGEXES = [
    /(?:session|sessid|clearance)/i,
    /(?:^|[._:-])(?:sid|sess|auth|authentication|authorization|oauth|oidc|sso|saml|jwt|bearer|idtoken|csrf|xsrf|logged_?in|passkey|credential|credentials|hmac|sig|signature|nonce|verifier|pkce|apikey|api_key|secret_key|session_key|auth_key|private_key|signing_key|access_key|encryption_key|master_key|user_key|auth_state|oauth_state|sso_state|oidc_state)(?:$|[._:-])/i,
    /^sb-[a-z0-9-]+-auth-token/i,
    /^_px(?:[23]|vid|hd)?$/i,
];

const SENSITIVE_COOKIE_VALUE_REGEXES = [
    /^"?eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"?$/,
    /^(?:Bearer|Basic)\s+\S{8,}$/i,
    /^"?(?:sk_live_|sk_test_|rk_live_|ghp_|gho_|ghu_|ghs_|github_pat_|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-|AKIA[0-9A-Z]{16})/,
];

const ENCRYPTED_TOKEN_RE = /^\[ENCRYPTED:enc2?:[a-f0-9]+:[a-f0-9]+:[a-f0-9]+\]$/i;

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

const isAlreadyProtectedValue = (val) =>
    typeof val === "string" &&
    (val.trim() === "[REDACTED]" || ENCRYPTED_TOKEN_RE.test(val.trim()));

/**
 * Checks if a key name matches sensitive patterns.
 * @param {string} key
 * @returns {boolean}
 */
export const isSensitiveKey = (key) => {
    if (!key || typeof key !== "string") return false;
    const lower = key.toLowerCase().replace(/[-_]/g, "");
    for (const s of SENSITIVE_KEYS) {
        if (lower === s || lower.includes(s)) return true;
    }
    return false;
};

/**
 * Checks if a cookie name or value represents a confidential security, session,
 * anti-bot/WAF clearance (e.g., cf_clearance, __cf_bm), CSRF, or auth cookie.
 * @param {string} name
 * @param {string} [value]
 * @returns {boolean}
 */
export const isSensitiveCookieKey = (name, value = "") => {
    if (!name || typeof name !== "string") return false;
    if (isSensitiveKey(name)) return true;

    const raw = name.trim().toLowerCase();
    if (!raw) return false;

    const norm = raw.replace(/[-_.\s:]/g, "");
    for (const s of SENSITIVE_KEYS) {
        if (norm === s || norm.includes(s)) return true;
    }

    if (SENSITIVE_COOKIE_EXACT.has(raw) || SENSITIVE_COOKIE_EXACT.has(norm)) {
        return true;
    }

    if (SENSITIVE_COOKIE_PREFIXES.some((prefix) => raw.startsWith(prefix))) {
        return true;
    }

    if (SENSITIVE_COOKIE_REGEXES.some((re) => re.test(raw))) {
        return true;
    }

    if (typeof value === "string" && value.trim()) {
        const trimmedVal = value.trim();
        if (SENSITIVE_COOKIE_VALUE_REGEXES.some((re) => re.test(trimmedVal))) {
            return true;
        }
    }

    return false;
};

/**
 * Encrypts a string using AES-256-GCM.
 * Without `aad`, preserves legacy format: "enc:<iv_hex>:<authTag_hex>:<ciphertext_hex>".
 * With `aad`, produces context-bound format: "enc2:<iv_hex>:<authTag_hex>:<ciphertext_hex>".
 *
 * @param {string} text
 * @param {string|Buffer} key
 * @param {{ aad?: string }} [options]
 * @returns {string}
 */
export const encryptText = (text, key, options = {}) => {
    if (typeof text !== "string") {
        text = JSON.stringify(text);
    }

    try {
        const keyBuffer = Buffer.isBuffer(key)
            ? key
            : Buffer.from(key, typeof key === "string" && key.length === 64 ? "hex" : "utf8");

        const normalizedKey = crypto.createHash("sha256").update(keyBuffer).digest();

        const iv = crypto.randomBytes(12); // 96-bit IV recommended for GCM
        const cipher = crypto.createCipheriv("aes-256-gcm", normalizedKey, iv);
        if (options.aad) {
            cipher.setAAD(Buffer.from(String(options.aad), "utf8"));
        }

        let ciphertext = cipher.update(text, "utf8", "hex");
        ciphertext += cipher.final("hex");

        const authTag = cipher.getAuthTag().toString("hex");
        const prefix = options.aad ? "enc2" : "enc";
        return `${prefix}:${iv.toString("hex")}:${authTag}:${ciphertext}`;
    } catch (err) {
        return "[ENCRYPTION_FAILED]";
    }
};

/**
 * Decrypts an AES-256-GCM encrypted string ("enc:" or context-bound "enc2:").
 *
 * @param {string} encryptedString
 * @param {string|Buffer} key
 * @param {{ aad?: string }} [options]
 * @returns {string}
 */
export const decryptText = (encryptedString, key, options = {}) => {
    if (!encryptedString || typeof encryptedString !== "string") {
        throw new Error("Invalid encrypted payload");
    }

    let payload = encryptedString.trim();
    if (payload.startsWith("[ENCRYPTED:") && payload.endsWith("]")) {
        payload = payload.slice(11, -1);
    }

    const isV2 = payload.startsWith("enc2:");
    const isV1 = payload.startsWith("enc:");
    if (!isV1 && !isV2) {
        throw new Error("Payload is not in valid encrypted format");
    }

    const parts = payload.split(":");
    if (parts.length !== 4) {
        throw new Error("Malformed ciphertext structure");
    }

    const [, ivHex, tagHex, cipherHex] = parts;

    const keyBuffer = Buffer.isBuffer(key)
        ? key
        : Buffer.from(key, typeof key === "string" && key.length === 64 ? "hex" : "utf8");
    const normalizedKey = crypto.createHash("sha256").update(keyBuffer).digest();

    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        normalizedKey,
        Buffer.from(ivHex, "hex")
    );
    if (isV2) {
        if (!options.aad) {
            throw new Error("Context AAD required for enc2 payload decryption");
        }
        decipher.setAAD(Buffer.from(String(options.aad), "utf8"));
    }
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));

    let decrypted = decipher.update(cipherHex, "hex", "utf8");
    decrypted += decipher.final("utf8");

    return decrypted;
};

/**
 * Sanitizes a cookie header string by encrypting or redacting confidential cookie values.
 * @param {string} cookieStr
 * @param {string} [key]
 * @returns {string}
 */
const sanitizeCookieHeader = (cookieStr, key) => {
    if (!cookieStr || typeof cookieStr !== "string") return cookieStr;
    return cookieStr
        .split(";")
        .map((part) => {
            const trimmed = part.trim();
            if (!trimmed) return part;
            const eqIdx = trimmed.indexOf("=");
            if (eqIdx <= 0) return part;

            const name = trimmed.slice(0, eqIdx).trim();
            const val = trimmed.slice(eqIdx + 1).trim();
            if (!val) return trimmed;
            if (isAlreadyProtectedValue(val)) return `${name}=${val}`;

            if (isSensitiveCookieKey(name, val)) {
                const secureVal = key
                    ? `[ENCRYPTED:${encryptText(val, key)}]`
                    : "[REDACTED]";
                return `${name}=${secureVal}`;
            }
            return trimmed;
        })
        .join("; ");
};

/**
 * Sanitizes an authorization header string.
 * @param {string} authHeader
 * @param {string} [key]
 * @returns {string}
 */
const sanitizeAuthHeader = (authHeader, key) => {
    if (!authHeader || typeof authHeader !== "string") return authHeader;
    const trimmed = authHeader.trim();
    if (isAlreadyProtectedValue(trimmed)) return trimmed;

    const parts = trimmed.split(/\s+/);
    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
        const token = parts[1];
        if (isAlreadyProtectedValue(token)) return `Bearer ${token}`;
        const secureToken = key
            ? `[ENCRYPTED:${encryptText(token, key)}]`
            : "[REDACTED]";
        return `Bearer ${secureToken}`;
    }
    return key ? `[ENCRYPTED:${encryptText(authHeader, key)}]` : "[REDACTED]";
};

/**
 * Deeply sanitizes and encrypts confidential fields within objects, headers, and request/response payloads.
 *
 * @param {*} data - The input data to sanitize (object, array, primitive).
 * @param {Object} [options]
 * @param {string} [options.key] - Master encryption key for AES-256-GCM.
 * @param {boolean} [options.encrypt=true] - If true and key is present, encrypts; otherwise redacts to "[REDACTED]".
 * @returns {*} Sanitized deep clone of data.
 */
export const secureSanitize = (data, options = {}) => {
    const { key, encrypt = true } = options;

    if (data === null || data === undefined) return data;

    if (typeof data !== "object") {
        return data;
    }

    if (data instanceof Date || data instanceof RegExp) {
        return data;
    }

    if (Array.isArray(data)) {
        return data.map((item) => secureSanitize(item, options));
    }

    const sanitized = {};
    for (const [k, v] of Object.entries(data)) {
        const lowerKey = k.toLowerCase();

        // Special handling for cookie and authorization headers
        if (lowerKey === "cookie" || lowerKey === "cookie2") {
            if (typeof v === "string") {
                sanitized[k] = sanitizeCookieHeader(v, encrypt ? key : null);
                continue;
            }
            if (Array.isArray(v)) {
                sanitized[k] = v.map((item) =>
                    typeof item === "string"
                        ? sanitizeCookieHeader(item, encrypt ? key : null)
                        : secureSanitize(item, options)
                );
                continue;
            }
        }

        if (lowerKey === "authorization") {
            if (typeof v === "string") {
                sanitized[k] = sanitizeAuthHeader(v, encrypt ? key : null);
                continue;
            }
            if (Array.isArray(v)) {
                sanitized[k] = v.map((item) =>
                    typeof item === "string"
                        ? sanitizeAuthHeader(item, encrypt ? key : null)
                        : secureSanitize(item, options)
                );
                continue;
            }
        }

        if (isSensitiveKey(k)) {
            if (typeof v === "string" && isAlreadyProtectedValue(v)) {
                sanitized[k] = v;
            } else if (encrypt && key && v !== null && v !== undefined) {
                const strVal = typeof v === "object" ? JSON.stringify(v) : String(v);
                sanitized[k] = `[ENCRYPTED:${encryptText(strVal, key)}]`;
            } else {
                sanitized[k] = "[REDACTED]";
            }
        } else if (typeof v === "object" && v !== null) {
            sanitized[k] = secureSanitize(v, options);
        } else {
            sanitized[k] = v;
        }
    }

    return sanitized;
};

/**
 * Recursively scans an object and discovers all fields containing [ENCRYPTED:enc:...] tokens,
 * returning their full dot-notation JSON paths and cipherText values.
 *
 * @param {Object} obj
 * @param {string} [prefix=""]
 * @returns {Array<{ fieldName: string, cipherText: string }>}
 */
export const findEncryptedFieldPaths = (obj, prefix = "") => {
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
};

const cryptoUtil = {
    isSensitiveKey,
    isSensitiveCookieKey,
    encryptText,
    decryptText,
    secureSanitize,
    findEncryptedFieldPaths,
};

export default cryptoUtil;
