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

