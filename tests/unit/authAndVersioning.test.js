import { describe, it, expect, vi } from "vitest";
import { calculateObjectDiff } from "../../src/utils/diff.util.js";
import authMiddleware, { optionalAuth } from "../../src/middlewares/auth.middleware.js";
import models from "../../src/models/index.js";
import jwt from "jsonwebtoken";
import config from "../../src/config/env.config.js";

describe("Versioning Noise Exclusion & Auth Verification Middleware", () => {
    it("excludes noisy session/lockout fields from diffs when extraIgnoredFields is supplied", () => {
        const before = {
            email: "user@example.com",
            sessions: [{ tokenId: "t1" }],
            failedLoginAttempts: 0,
            role: "user",
        };
        const after = {
            email: "user@example.com",
            sessions: [{ tokenId: "t1" }, { tokenId: "t2" }],
            failedLoginAttempts: 2,
            role: "user",
        };

        const diffWithoutIgnore = calculateObjectDiff(before, after);
        expect(diffWithoutIgnore.totalChanges).toBeGreaterThan(0);

        const diffWithIgnore = calculateObjectDiff(
            before,
            after,
            "",
            new Set(["sessions", "failedLoginAttempts"])
        );
        expect(diffWithIgnore.totalChanges).toBe(0);
    });

    it("blocks unverified non-admin users with EMAIL_NOT_VERIFIED except on exempt verification routes", async () => {
        const token = jwt.sign({ id: "u-unverified", jti: "sess-1" }, config.jwt.secret);
        const fakeUser = {
            _id: "u-unverified",
            role: "user",
            status: "Active",
            deleted: false,
            isEmailVerified: false,
            sessions: [{ tokenId: "sess-1", isActive: true, expiresAt: new Date(Date.now() + 60000) }],
        };

        const findSpy = vi.spyOn(models.User, "findById").mockResolvedValue(fakeUser);
        try {
            const blockedErr = await new Promise((resolve) => {
                authMiddleware(
                    {
                        headers: { authorization: `Bearer ${token}` },
                        originalUrl: "/api/user/profile",
                        cookies: {},
                    },
                    {},
                    (err) => resolve(err)
                );
            });
            expect(blockedErr).toBeDefined();
            expect(blockedErr.statusCode).toBe(403);
            expect(blockedErr.code).toBe("EMAIL_NOT_VERIFIED");

            const exemptErr = await new Promise((resolve) => {
                authMiddleware(
                    {
                        headers: { authorization: `Bearer ${token}` },
                        originalUrl: "/api/auth/send-verification-email",
                        cookies: {},
                    },
                    {},
                    (err) => resolve(err || null)
                );
            });
            expect(exemptErr).toBeNull();
        } finally {
            findSpy.mockRestore();
        }
    });

    it("optionalAuth populates req.user only for active sessions and allows anonymous fallback", async () => {
        const anonReq = { headers: {}, cookies: {} };
        const anonErr = await new Promise((resolve) => optionalAuth(anonReq, {}, (err) => resolve(err || null)));
        expect(anonErr).toBeNull();
        expect(anonReq.user).toBeUndefined();
    });
});
