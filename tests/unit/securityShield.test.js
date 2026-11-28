import { describe, it, expect } from "vitest";
import {
    classifySuspiciousRequest,
    hasHiddenDotSegment,
    createSecurityShieldMiddleware,
} from "../../src/middlewares/securityShield.middleware.js";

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

describe("Security Shield & Vulnerability Scanner Defense", () => {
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
        }

        // Third probe triggers threshold jail (429 + Retry-After)
        const jailReq = { originalUrl: "/.env", ip: "198.51.100.11", headers: {} };
        const jailRes = createMockRes();
        shield(jailReq, jailRes, () => {});
        expect(jailRes.statusCode).toBe(429);
        expect(jailRes.headers["retry-after"]).toBeDefined();

        // Subsequent normal request from jailed IP is short-circuited and skips DB logging
        const followReq = { originalUrl: "/api/auth/login", ip: "198.51.100.11", headers: {} };
        const followRes = createMockRes();
        shield(followReq, followRes, () => {});
        expect(followRes.statusCode).toBe(429);
        expect(followReq.skipDbRequestLog).toBe(true);
    });
});
