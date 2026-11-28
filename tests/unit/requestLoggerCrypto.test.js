import { describe, it, expect } from "vitest";
import express from "express";
import models from "../../src/models/index.js";
import config from "../../src/config/env.config.js";
import requestLoggerMiddleware from "../../src/middlewares/requestLogger.middleware.js";
import errorHandler from "../../src/middlewares/errorHandler.middleware.js";
import {
    isSensitiveKey,
    isSensitiveCookieKey,
    secureSanitize,
    encryptText,
    decryptText,
    findEncryptedFieldPaths,
} from "../../src/utils/crypto.util.js";

const { RequestLog } = models;
const TEST_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

describe("Request Logger & Cryptographic Sanitization", () => {
    it("encrypts confidential cookies (cf_clearance, __cf_bm, PHPSESSID) while leaving harmless UI cookies readable and idempotent", () => {
        const headers = {
            cookie: "vite-ui-theme=light; cf_clearance=secret-clearance-123; __cf_bm=bm-secret-456; PHPSESSID=php-secret-789",
            "cf-ray": "9a1b2c3d4e5f-BOM",
            "x-api-key": "ak_live_secretapikey",
            authorization: "Bearer my-super-secret-bearer",
        };

        const sanitized = secureSanitize(headers, { key: TEST_KEY });

        expect(sanitized["cf-ray"]).toBe(headers["cf-ray"]);
        expect(sanitized["x-api-key"]).toMatch(/^\[ENCRYPTED:enc:/);
        expect(sanitized.authorization).toMatch(/^Bearer \[ENCRYPTED:enc:/);
        expect(sanitized.cookie).toContain("vite-ui-theme=light");
        expect(sanitized.cookie).not.toContain("secret-clearance-123");
        expect(sanitized.cookie).not.toContain("bm-secret-456");
        expect(sanitized.cookie).not.toContain("php-secret-789");

        const paths = findEncryptedFieldPaths({ requestHeaders: sanitized });
        expect(paths.some((p) => p.fieldName === "requestHeaders.cookie.cf_clearance")).toBe(true);
        expect(paths.some((p) => p.fieldName === "requestHeaders.cookie.__cf_bm")).toBe(true);
        expect(paths.some((p) => p.fieldName === "requestHeaders.cookie.PHPSESSID")).toBe(true);

        const clearanceCipher = paths.find((p) => p.fieldName === "requestHeaders.cookie.cf_clearance")?.cipherText;
        expect(decryptText(clearanceCipher, TEST_KEY)).toBe("secret-clearance-123");

        // Idempotency
        expect(secureSanitize(sanitized, { key: TEST_KEY })).toEqual(sanitized);
    });

    it("supports context-bound enc2 AAD encryption and blocks decryption without matching AAD", () => {
        const cipherV2 = encryptText("app-secret-value", TEST_KEY, { aad: "tenant:key" });
        expect(cipherV2.startsWith("enc2:")).toBe(true);
        expect(() => decryptText(cipherV2, TEST_KEY)).toThrow(/Context AAD required/i);
        expect(decryptText(cipherV2, TEST_KEY, { aad: "tenant:key" })).toBe("app-secret-value");
    });

    it("handles missing encryption key by redacting confidential cookies", () => {
        const sanitized = secureSanitize({
            cookie: "cf_clearance=secret123; vite-ui-theme=dark",
        });
        expect(sanitized.cookie).toBe("cf_clearance=[REDACTED]; vite-ui-theme=dark");
        expect(isSensitiveKey("set-cookie")).toBe(true);
        expect(isSensitiveCookieKey("vite-ui-theme", "dark")).toBe(false);
        expect(isSensitiveCookieKey("cf_clearance", "secret123")).toBe(true);
    });

    it("captures durationMs, encrypted cookies, and errorDetails from finished requests", async () => {
        const savedLogs = [];
        const originalDbDescriptor = Object.getOwnPropertyDescriptor(RequestLog, "db");
        const originalSave = RequestLog.prototype.save;

        Object.defineProperty(RequestLog, "db", {
            configurable: true,
            get: () => ({ readyState: 1 }),
        });
        RequestLog.prototype.save = async function () {
            savedLogs.push(this.toObject());
            return this;
        };

        const app = express();
        app.use(express.json());
        app.use(requestLoggerMiddleware);
        app.post("/api/test-cookie-log", (req, res) => {
            res.status(200).json({ ok: true, cf_clearance: "resp-clearance-val" });
        });
        app.get("/api/test-error-log", () => {
            throw new TypeError("Boom during handler");
        });
        app.use(errorHandler);

        const server = app.listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        const port = server.address().port;

        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/test-cookie-log`, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    cookie: "vite-ui-theme=light; cf_clearance=secret_cf_token_123",
                },
                body: JSON.stringify({ hello: "world", cf_clearance: "body_cf_secret" }),
            });
            expect(res.status).toBe(200);

            const errRes = await fetch(`http://127.0.0.1:${port}/api/test-error-log`);
            expect(errRes.status).toBe(500);

            for (let i = 0; i < 30 && savedLogs.length < 2; i += 1) {
                await new Promise((r) => setTimeout(r, 25));
            }

            expect(savedLogs.length).toBe(2);
            const okEntry = savedLogs.find((l) => l.requestUrl === "/api/test-cookie-log");
            expect(okEntry).toBeDefined();
            expect(typeof okEntry.durationMs).toBe("number");
            expect(okEntry.requestHeaders.cookie).toContain("vite-ui-theme=light");
            expect(okEntry.requestHeaders.cookie).not.toContain("secret_cf_token_123");

            const discovered = findEncryptedFieldPaths(okEntry);
            const clearanceEntry = discovered.find((d) => d.fieldName === "requestHeaders.cookie.cf_clearance");
            expect(clearanceEntry).toBeDefined();
            expect(decryptText(clearanceEntry.cipherText, config.logEncryptionKey)).toBe("secret_cf_token_123");

            const errEntry = savedLogs.find((l) => l.requestUrl === "/api/test-error-log");
            expect(errEntry).toBeDefined();
            expect(errEntry.requestStatus).toBe("Failed");
            expect(errEntry.errorDetails?.name).toBe("TypeError");
            expect(errEntry.errorDetails?.message).toContain("Boom during handler");
            expect(errEntry.errorDetails?.stack).toBeDefined();
        } finally {
            await new Promise((resolve) => server.close(resolve));
            RequestLog.prototype.save = originalSave;
            if (originalDbDescriptor) {
                Object.defineProperty(RequestLog, "db", originalDbDescriptor);
            } else {
                delete RequestLog.db;
            }
        }
    });
});
