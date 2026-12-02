import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import models from "../../src/models/index.js";
import requestLoggerMiddleware from "../../src/middlewares/requestLogger.middleware.js";
import { getDbRequestLogs } from "../../src/controllers/logs.controller.js";
import logArchiveService from "../../src/services/logArchive.service.js";
import { getLiveMetrics } from "../../src/sockets/socket.js";
import { resolveRequestOrigin, parseClientBrowserInfo } from "../../src/utils/requestContext.util.js";
import {
    extractRequestOrigin,
    extractRequestBrowser,
    formatRequestDuration,
} from "../../frontend/apps/admin/src/lib/utils.js";

const { RequestLog } = models;

describe("Request Origin, Browser/User-Agent Detection & Processing Duration Tracking", () => {
    it("resolves explicit Origin, Referer fallback, and Sec-Fetch-Site same-origin fallback", () => {
        expect(
            resolveRequestOrigin({
                headers: { origin: "http://localhost:5173/", referer: "http://localhost:5173/admin" },
            })
        ).toBe("http://localhost:5173");

        expect(
            resolveRequestOrigin({
                headers: {
                    host: "api.example.com",
                    referer: "https://api.example.com/admin/db-requests?tab=live",
                    "sec-fetch-site": "same-origin",
                },
            })
        ).toBe("https://api.example.com");

        expect(
            resolveRequestOrigin({
                headers: {
                    "x-forwarded-host": "api.example.com",
                    "x-forwarded-proto": "https",
                    "sec-fetch-site": "same-origin",
                },
            })
        ).toBe("https://api.example.com");

        expect(
            resolveRequestOrigin(
                {
                    headers: {
                        host: "api.example.com",
                        "sec-fetch-site": "same-origin",
                    },
                },
                { allowSecFetchFallback: false, fallback: null }
            )
        ).toBeNull();

        expect(
            resolveRequestOrigin({
                headers: { origin: "null", referer: "https://partner.example.com/form" },
            })
        ).toBe("https://partner.example.com");

        expect(resolveRequestOrigin({ headers: { origin: "null" } })).toBe("null");

        expect(
            resolveRequestOrigin({
                headers: { host: "api.example.com", "user-agent": "curl/8.7.1" },
            })
        ).toBe("Unknown");
    });

    it("identifies desktop/mobile browsers (including Brave via Sec-CH-UA), CLI clients, and bots", () => {
        const brave = parseClientBrowserInfo({
            headers: {
                "user-agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
                "sec-ch-ua": '"Chromium";v="153", "Not:A-Brand";v="24", "Brave";v="153"',
                "sec-ch-ua-platform": '"Windows"',
                "sec-ch-ua-mobile": "?0",
            },
        });
        expect(brave.browser).toBe("Brave");
        expect(brave.label).toBe("Brave 153");
        expect(brave.os).toBe("Windows");
        expect(brave.device).toBe("desktop");
        expect(brave.isBrowser).toBe(true);

        const edge = parseClientBrowserInfo({
            headers: {
                "user-agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
            },
        });
        expect(edge.browser).toBe("Edge");
        expect(edge.label).toBe("Edge 130");
        expect(edge.isBrowser).toBe(true);

        const firefox = parseClientBrowserInfo({
            headers: {
                "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
            },
        });
        expect(firefox.browser).toBe("Firefox");
        expect(firefox.label).toBe("Firefox 133");
        expect(firefox.os).toBe("Linux");
        expect(firefox.isBrowser).toBe(true);

        const mobileSafari = parseClientBrowserInfo({
            headers: {
                "user-agent":
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
            },
        });
        expect(mobileSafari.browser).toBe("Mobile Safari");
        expect(mobileSafari.label).toBe("Mobile Safari 18.1");
        expect(mobileSafari.os).toBe("iOS");
        expect(mobileSafari.device).toBe("mobile");
        expect(mobileSafari.isBrowser).toBe(true);

        const headless = parseClientBrowserInfo({
            headers: {
                "user-agent":
                    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36",
            },
        });
        expect(headless.browser).toBe("Chrome Headless");
        expect(headless.device).toBe("bot");
        expect(headless.isBrowser).toBe(false);

        const curl = parseClientBrowserInfo({ headers: { "user-agent": "curl/8.7.1" } });
        expect(curl.browser).toBe("curl");
        expect(curl.label).toBe("curl 8.7.1");
        expect(curl.device).toBe("cli");
        expect(curl.isBrowser).toBe(false);

        const render = parseClientBrowserInfo({ headers: { "user-agent": "Render/1.0" } });
        expect(render.browser).toBe("Render Health Probe");
        expect(render.label).toBe("Render Health Probe 1");
        expect(render.device).toBe("bot");
        expect(render.isBrowser).toBe(false);

        const empty = parseClientBrowserInfo({ headers: {} });
        expect(empty.browser).toBe("Unknown");
        expect(empty.isBrowser).toBe(false);
    });

    it("extracts origin, browser, and formats duration from both legacy archive logs and new logs in admin UI utils", () => {
        const legacyRecord = {
            origin: "Unknown",
            durationMs: 420,
            requestHeaders: {
                host: "admin.example.com",
                referer: "https://admin.example.com/admin",
                "sec-fetch-site": "same-origin",
                "sec-ch-ua": '"Chromium";v="153", "Not:A-Brand";v="24", "Brave";v="153"',
                "user-agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
            },
        };
        expect(extractRequestOrigin(legacyRecord)).toBe("https://admin.example.com");
        const legacyBrowser = extractRequestBrowser(legacyRecord);
        expect(legacyBrowser.label).toBe("Brave 153");
        expect(legacyBrowser.os).toBe("Windows");
        expect(legacyBrowser.device).toBe("desktop");
        expect(formatRequestDuration(legacyRecord).shortLabel).toBe("420 ms");
        expect(formatRequestDuration(legacyRecord).badgeClass).toContain("amber");

        const newRecord = {
            origin: "https://admin.example.com",
            browser: "Firefox 133",
            durationMs: 6679,
            clientInfo: { browser: "Firefox", browserVersion: "133", os: "Linux", device: "desktop", isBrowser: true },
        };
        expect(extractRequestOrigin(newRecord)).toBe("https://admin.example.com");
        expect(extractRequestBrowser(newRecord).label).toBe("Firefox 133");
        expect(extractRequestBrowser(newRecord).subtitle).toBe("Linux • desktop");
        expect(formatRequestDuration(newRecord).shortLabel).toBe("6,679 ms");
        expect(formatRequestDuration(newRecord).label).toBe("6,679 ms (6.68s)");
        expect(formatRequestDuration(newRecord).badgeClass).toContain("rose");
        expect(formatRequestDuration({ durationMs: 45 }).badgeClass).toContain("emerald");
        expect(formatRequestDuration({}).ms).toBeNull();
    });

    it("persists resolved origin, browser, clientInfo, userAgent, and durationMs via requestLoggerMiddleware and emits live telemetry", async () => {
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
        app.use(requestLoggerMiddleware);
        app.get("/api/admin-panel-probe", (req, res) => {
            res.status(200).json({ ok: true });
        });

        const server = app.listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        const port = server.address().port;

        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/admin-panel-probe`, {
                method: "GET",
                headers: {
                    referer: `http://127.0.0.1:${port}/admin/db-requests`,
                    "sec-fetch-site": "same-origin",
                    "sec-ch-ua": '"Not-A.Brand";v="99", "Google Chrome";v="157", "Chromium";v="157"',
                    "sec-ch-ua-platform": '"Windows"',
                    "user-agent":
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
                },
            });
            expect(res.status).toBe(200);

            for (let i = 0; i < 20 && savedLogs.length === 0; i += 1) {
                await new Promise((r) => setTimeout(r, 25));
            }

            expect(savedLogs).toHaveLength(1);
            const entry = savedLogs[0];
            expect(entry.origin).toBe(`http://127.0.0.1:${port}`);
            expect(entry.browser).toBe("Chrome 157");
            expect(entry.clientInfo.browser).toBe("Chrome");
            expect(entry.clientInfo.os).toBe("Windows");
            expect(entry.clientInfo.device).toBe("desktop");
            expect(entry.clientInfo.isBrowser).toBe(true);
            expect(entry.userAgent).toContain("Chrome/157.0.0.0");
            expect(typeof entry.durationMs).toBe("number");
            expect(entry.durationMs).toBeGreaterThanOrEqual(0);

            const liveSnap = getLiveMetrics();
            const recent = liveSnap.recentRequests.find((r) => r.url === "/api/admin-panel-probe");
            expect(recent).toBeDefined();
            expect(recent.origin).toBe(`http://127.0.0.1:${port}`);
            expect(recent.browser).toBe("Chrome 157");
            expect(recent.clientInfo.browser).toBe("Chrome");
            expect(typeof recent.durationMs).toBe("number");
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

    it("supports durationMs/origin/browser sorting and user-agent/origin search in getDbRequestLogs", async () => {
        const origCount = RequestLog.countDocuments;
        const origFind = RequestLog.find;
        let capturedFilter = null;
        let capturedSort = null;

        RequestLog.countDocuments = async (f) => {
            capturedFilter = f;
            return 0;
        };
        RequestLog.find = (f) => {
            capturedFilter = f;
            return {
                sort(s) {
                    capturedSort = s;
                    return this;
                },
                skip() {
                    return this;
                },
                limit() {
                    return this;
                },
                populate() {
                    return this;
                },
                allowDiskUse() {
                    return this;
                },
                lean: async () => [],
            };
        };

        try {
            const req = {
                query: {
                    search: "Brave",
                    sortBy: "durationMs",
                    order: "desc",
                },
            };
            let payload = null;
            let resolveResponse;
            const responseDone = new Promise((resolve) => {
                resolveResponse = resolve;
            });
            const res = {
                status() {
                    return this;
                },
                json(body) {
                    payload = body;
                    resolveResponse();
                    return this;
                },
            };

            getDbRequestLogs(req, res, (err) => {
                if (err) throw err;
            });
            await responseDone;

            expect(capturedSort).toEqual({ durationMs: -1 });
            expect(payload.data.filters.sortBy).toBe("durationMs");
            expect(capturedFilter.$or.some((c) => "origin" in c)).toBe(true);
            expect(capturedFilter.$or.some((c) => "browser" in c)).toBe(true);
            expect(capturedFilter.$or.some((c) => "userAgent" in c)).toBe(true);
            expect(capturedFilter.$or.some((c) => "clientInfo.browser" in c)).toBe(true);
            expect(capturedFilter.$or.some((c) => "clientInfo.os" in c)).toBe(true);
        } finally {
            RequestLog.countDocuments = origCount;
            RequestLog.find = origFind;
        }
    });

    describe("Archive full-text search across origin, browser, and userAgent", () => {
        const testDate = "2026-12-01";
        beforeEach(() => {
            logArchiveService.clearMemoryCache();
            logArchiveService.inMemoryCache.set(testDate, {
                cachedAt: Date.now(),
                logs: [
                    {
                        _id: "arch-1",
                        requestMethod: "GET",
                        requestUrl: "/api/profile",
                        responseStatus: 200,
                        durationMs: 42,
                        origin: "https://portal.example.org",
                        browser: "Brave 153",
                        userAgent: "Mozilla/5.0 Chrome/153.0.0.0",
                        clientInfo: { browser: "Brave", os: "Windows", device: "desktop" },
                        ipAddress: { clientIp: "203.0.113.10" },
                        createdAt: "2026-12-01T10:00:00.000Z",
                    },
                    {
                        _id: "arch-2",
                        requestMethod: "POST",
                        requestUrl: "/api/webhook",
                        responseStatus: 200,
                        durationMs: 1620,
                        origin: "Unknown",
                        browser: "curl 8.7.1",
                        userAgent: "curl/8.7.1",
                        clientInfo: { browser: "curl", os: null, device: "cli" },
                        ipAddress: { clientIp: "203.0.113.20" },
                        createdAt: "2026-12-01T10:05:00.000Z",
                    },
                ],
            });
        });

        it("matches archived logs by browser, OS, origin, or userAgent", async () => {
            const byBrowser = await logArchiveService.queryArchiveLogs({ date: testDate, search: "brave" });
            expect(byBrowser.logs.map((l) => l._id)).toEqual(["arch-1"]);

            const byOrigin = await logArchiveService.queryArchiveLogs({ date: testDate, search: "portal.example.org" });
            expect(byOrigin.logs.map((l) => l._id)).toEqual(["arch-1"]);

            const byUa = await logArchiveService.queryArchiveLogs({ date: testDate, search: "curl/8.7.1" });
            expect(byUa.logs.map((l) => l._id)).toEqual(["arch-2"]);

            const sortedByDuration = await logArchiveService.queryArchiveLogs({
                date: testDate,
                sort: { durationMs: -1 },
            });
            expect(sortedByDuration.logs.map((l) => l._id)).toEqual(["arch-2", "arch-1"]);
        });
    });
});
