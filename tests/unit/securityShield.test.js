import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import models from "../../src/models/index.js";
import requestLoggerMiddleware from "../../src/middlewares/requestLogger.middleware.js";
import { getDbRequestLogs } from "../../src/controllers/logs.controller.js";
import logArchiveService from "../../src/services/logArchive.service.js";
import {
    classifySuspiciousRequest,
    hasHiddenDotSegment,
    createSecurityShieldMiddleware,
    isEnvProbePath,
    buildEnvDecoyPayload,
    classifySecurityThreat,
    annotateSuspiciousLogRecord,
    buildSuspiciousRequestQuery,
} from "../../src/middlewares/securityShield.middleware.js";
import { classifySuspiciousRecord } from "../../frontend/apps/admin/src/lib/utils.js";
import app from "../../src/app.js";

const { RequestLog } = models;

const createMockRes = () => {
    const res = {
        statusCode: 200,
        headers: {},
        body: null,
        contentType: null,
        setHeader(k, v) {
            this.headers[k.toLowerCase()] = v;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        type(t) {
            this.contentType = t;
            return this;
        },
        send(payload) {
            this.body = payload;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    return res;
};

describe("Security Shield, /.env Honeypot & Suspicious Log Detection", () => {
    it("detects hidden dotfiles, traversal, exploit paths, and restricted extensions while preserving safe routes", () => {
        expect(hasHiddenDotSegment("/.env")).toBe(true);
        expect(hasHiddenDotSegment("/.well-known/security.txt")).toBe(false);

        expect(classifySuspiciousRequest("/../etc/passwd")).toBe("traversal_probe");
        expect(classifySuspiciousRequest("/%2eenv")).toBe("dotfile_probe");
        expect(classifySuspiciousRequest("/.git/config")).toBe("dotfile_probe");
        expect(classifySuspiciousRequest("/logs/logs-2026-01-01.html")).toBe("restricted_static_path");
        expect(classifySuspiciousRequest("/wp-login.php")).toBe("exploit_probe");
        expect(classifySuspiciousRequest("/backup.sql")).toBe("exploit_probe");
        expect(classifySuspiciousRequest("/secret.pem")).toBe("restricted_extension_probe");

        expect(classifySuspiciousRequest("/api/auth/login")).toBeNull();
        expect(classifySuspiciousRequest("/api/logs/db-request-logs")).toBeNull();
        expect(classifySuspiciousRequest("/admin/stream")).toBeNull();
    });

    it("returns 404 for single suspicious probes and temporarily jails repeat scanner IPs with 429", () => {
        const shield = createSecurityShieldMiddleware({
            threshold: 3,
            windowMs: 60 * 1000,
            banDurationMs: 60 * 1000,
        });

        // Clean request passes through
        let nextCalled = false;
        const okReq = { originalUrl: "/api/auth/me", ip: "198.51.100.10", headers: {} };
        shield(okReq, createMockRes(), () => {
            nextCalled = true;
        });
        expect(nextCalled).toBe(true);

        // First two probes return 404 plain text
        for (let i = 0; i < 2; i += 1) {
            const req = { originalUrl: "/wp-login.php", ip: "198.51.100.11", headers: {} };
            const res = createMockRes();
            shield(req, res, () => {});
            expect(res.statusCode).toBe(404);
            expect(res.body).toBe("Not Found");
            expect(req.suspiciousActivity?.isSuspicious).toBe(true);
            expect(req.suspiciousActivity?.reason).toBe("exploit_probe");
        }

        // Third probe triggers threshold jail (429 + Retry-After)
        const jailReq = { originalUrl: "/.env", ip: "198.51.100.11", headers: {} };
        const jailRes = createMockRes();
        shield(jailReq, jailRes, () => {});
        expect(jailRes.statusCode).toBe(429);
        expect(jailRes.headers["retry-after"]).toBeDefined();
        expect(jailReq.suspiciousActivity?.rateLimited).toBe(true);

        // Subsequent normal request from jailed IP is short-circuited and skips DB logging
        const followReq = { originalUrl: "/api/auth/login", ip: "198.51.100.11", headers: {} };
        const followRes = createMockRes();
        shield(followReq, followRes, () => {});
        expect(followRes.statusCode).toBe(429);
        expect(followReq.skipDbRequestLog).toBe(true);
        expect(followReq.suspiciousActivity?.reason).toBe("scanner_throttled");
    });

    it("matches /.env variants cleanly and sanitizes reflected decoy telemetry", () => {
        for (const p of ["/.env", "/.env.local", "/.env.production", "/config/.env.swp", "/api/.env", "/%2eenv", "/%252eenv"]) {
            expect(isEnvProbePath(p)).toBe(true);
        }
        for (const p of ["/", "/health", "/api/auth/me", "/.well-known/security.txt", "/.git/HEAD", "/wp-admin/"]) {
            expect(isEnvProbePath(p)).toBe(false);
        }

        const payload = buildEnvDecoyPayload(
            {
                originalUrl: "/.env\r\nFAKE_INJECTION=1",
                ip: "143.246.210.97",
                headers: { "user-agent": "BadBot/1.0\r\nINJECTED_KEY=evil\x1b[31m" },
            },
            { rateLimited: true, retryAfterSec: 900, hitCount: 15 }
        );
        expect(payload).toMatch(/RATE LIMITED/);
        expect(payload).toMatch(/ABUSER_IP=143\.246\.210\.97/);
        expect(payload).toMatch(/STRIKE_COUNT=15/);
        expect(payload).not.toMatch(/\nINJECTED_KEY=evil/);
        expect(payload).not.toMatch(/\nFAKE_INJECTION=1/);
        expect(payload).not.toMatch(/\x1b/);
    });

    it("serves plain-text decoy responses on /.env before securityShieldMiddleware and preserves 429 decoy output when throttled", async () => {
        const shield = createSecurityShieldMiddleware({ threshold: 3, windowMs: 60_000, banDurationMs: 60_000 });
        const testApp = express();
        let lastSkip = null;
        let lastActivity = null;

        testApp.use((req, res, next) => {
            res.on("finish", () => {
                lastSkip = Boolean(req.skipDbRequestLog);
                lastActivity = req.suspiciousActivity || null;
            });
            next();
        });
        testApp.use(shield.handleEnvDecoy);
        testApp.use(shield);
        testApp.get("/ok", (_req, res) => res.status(200).send("ok"));

        const hit1 = await request(testApp).get("/.env");
        expect(hit1.status).toBe(200);
        expect(hit1.headers["content-type"]).toMatch(/^text\/plain/i);
        expect(hit1.headers["x-robots-tag"]).toBe("noindex, nofollow");
        expect(hit1.text).toMatch(/NICE TRY, PARASITE/i);
        expect(lastActivity?.reason).toBe("env_honeypot_probe");
        expect(lastSkip).toBe(false);

        const hit2 = await request(testApp).get("/.git/HEAD");
        expect(hit2.status).toBe(404);
        expect(hit2.text).toBe("Not Found");

        const hit3 = await request(testApp).get("/.env.production");
        expect(hit3.status).toBe(429);
        expect(hit3.headers["content-type"]).toMatch(/^text\/plain/i);
        expect(hit3.headers["retry-after"]).toBeDefined();
        expect(hit3.text).toMatch(/RATE LIMITED/);
        expect(hit3.text).toMatch(/NICE TRY, PARASITE/i);

        const hit4 = await request(testApp).get("/.env");
        expect(hit4.status).toBe(429);
        expect(hit4.text).toMatch(/NICE TRY, PARASITE/i);
        expect(lastSkip).toBe(true);
    });

    it("persists isSuspicious, suspiciousReason, and suspiciousDetails via requestLoggerMiddleware", async () => {
        const savedLogs = [];
        const origReadyStateDescriptor = Object.getOwnPropertyDescriptor(RequestLog.db, "readyState");
        const origSave = RequestLog.prototype.save;

        Object.defineProperty(RequestLog.db, "readyState", { configurable: true, get: () => 1 });
        RequestLog.prototype.save = async function () {
            savedLogs.push(this.toObject());
            return this;
        };

        const shield = createSecurityShieldMiddleware({ threshold: 10 });
        const mockApp = express();
        mockApp.use(requestLoggerMiddleware);
        mockApp.use(shield.handleEnvDecoy);
        mockApp.use(shield);
        mockApp.get("/api/users", (_req, res) => res.json({ ok: true }));

        try {
            await request(mockApp).get("/.env");
            await request(mockApp).get("/wp-admin/");
            await request(mockApp).get("/api/users");
            await new Promise((r) => setTimeout(r, 40));

            expect(savedLogs).toHaveLength(3);
            const envLog = savedLogs.find((l) => l.requestUrl === "/.env");
            expect(envLog.responseStatus).toBe(200);
            expect(envLog.isSuspicious).toBe(true);
            expect(envLog.suspiciousReason).toBe("env_honeypot_probe");

            const wpLog = savedLogs.find((l) => l.requestUrl === "/wp-admin/");
            expect(wpLog.responseStatus).toBe(404);
            expect(wpLog.isSuspicious).toBe(true);
            expect(wpLog.suspiciousReason).toBe("exploit_probe");

            const okLog = savedLogs.find((l) => l.requestUrl === "/api/users");
            expect(okLog.isSuspicious).toBe(false);
            expect(okLog.suspiciousReason).toBeNull();
        } finally {
            RequestLog.prototype.save = origSave;
            if (origReadyStateDescriptor) {
                Object.defineProperty(RequestLog.db, "readyState", origReadyStateDescriptor);
            } else {
                delete RequestLog.db.readyState;
            }
        }
    });

    it("aligns backend annotateSuspiciousLogRecord, buildSuspiciousRequestQuery, and frontend classifySuspiciousRecord", () => {
        expect(classifySecurityThreat("/.env")).toBe("env_honeypot_probe");
        expect(classifySecurityThreat("/wp-admin/")).toBe("exploit_probe");
        expect(classifySecurityThreat("/.git/HEAD")).toBe("dotfile_probe");
        expect(classifySecurityThreat("/api/health")).toBeNull();

        const legacyEnv = annotateSuspiciousLogRecord({
            requestUrl: "/.env.production",
            responseStatus: 404,
        });
        expect(legacyEnv.isSuspicious).toBe(true);
        expect(legacyEnv.suspiciousReason).toBe("env_honeypot_probe");
        expect(legacyEnv.suspiciousDetails?.inferredFromPath).toBe(true);

        const allSuspQuery = buildSuspiciousRequestQuery();
        expect(Array.isArray(allSuspQuery.$or)).toBe(true);

        const uiEnv = classifySuspiciousRecord({ requestUrl: "/config/.env.swp", responseStatus: 429 });
        expect(uiEnv.isSuspicious).toBe(true);
        expect(uiEnv.reason).toBe("env_honeypot_probe");
        expect(uiEnv.rateLimited).toBe(true);

        expect(classifySuspiciousRecord({ requestUrl: "/admin/db-requests", responseStatus: 200 }).isSuspicious).toBe(false);
    });

    it("supports suspicious filters in getDbRequestLogs and isSuspicious queries in logArchiveService", async () => {
        const origCount = RequestLog.countDocuments;
        const origFind = RequestLog.find;
        const origGetArchiveLogs = logArchiveService.getArchiveLogs.bind(logArchiveService);

        RequestLog.countDocuments = async (q) => (JSON.stringify(q).includes("$or") ? 2 : 5);
        RequestLog.find = () => ({
            sort() { return this; },
            skip() { return this; },
            limit() { return this; },
            populate() { return this; },
            allowDiskUse() { return this; },
            async lean() {
                return [{ _id: "1", requestUrl: "/.env", requestMethod: "GET", responseStatus: 200 }];
            },
        });
        logArchiveService.getArchiveLogs = async () => [
            { _id: "a1", requestUrl: "/.env", requestMethod: "GET", responseStatus: 404, createdAt: "2026-12-30T06:20:14Z" },
            { _id: "a2", requestUrl: "/wp-admin/", requestMethod: "GET", responseStatus: 404, createdAt: "2026-12-30T02:19:47Z" },
            { _id: "a3", requestUrl: "/api/auth/me", requestMethod: "GET", responseStatus: 200, createdAt: "2026-12-30T05:00:00Z" },
        ];

        try {
            const dbPayload = await new Promise((resolve, reject) => {
                getDbRequestLogs(
                    { query: { suspicious: "true", suspiciousReason: "env_honeypot_probe" } },
                    { status() { return this; }, json(p) { resolve(p); } },
                    (err) => { if (err) reject(err); }
                );
            });
            expect(dbPayload.data.suspiciousCount).toBe(2);
            expect(dbPayload.data.logs[0].isSuspicious).toBe(true);
            expect(dbPayload.data.logs[0].suspiciousReason).toBe("env_honeypot_probe");

            const archiveRes = await logArchiveService.queryArchiveLogs({
                date: "2026-12-30",
                filter: { isSuspicious: true },
            });
            expect(archiveRes.pagination.total).toBe(2);
            expect(archiveRes.stats.suspiciousCount).toBe(2);
            expect(archiveRes.logs.map((l) => l._id)).toEqual(["a1", "a2"]);
        } finally {
            RequestLog.countDocuments = origCount;
            RequestLog.find = origFind;
            logArchiveService.getArchiveLogs = origGetArchiveLogs;
        }
    });

    it("mounts public /.env decoy on the main boilerplate Express app before securityShieldMiddleware", async () => {
        for (const route of ["/.env", "/.env.production", "/%2eenv"]) {
            const res = await request(app).get(route);
            expect(res.status).toBe(200);
            expect(res.headers["content-type"]).toMatch(/^text\/plain/i);
            expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
            expect(res.text).toMatch(/NICE TRY, PARASITE/i);
        }

        const gitRes = await request(app).get("/.git/HEAD");
        expect(gitRes.status).toBe(404);

        const healthRes = await request(app).get("/health");
        expect(healthRes.status).toBe(200);
        expect(healthRes.body.status).toBe("healthy");
    });
});
