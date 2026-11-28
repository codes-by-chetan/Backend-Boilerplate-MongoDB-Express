import { describe, it, expect } from "vitest";
import getIpDetails from "../../src/utils/getIpDetails.js";
import { isLocalOrPrivateIp } from "../../src/utils/geoIp.util.js";
import { buildIpFilterCondition } from "../../src/controllers/logs.controller.js";
import { authRateLimiterInstance } from "../../src/middlewares/authRateLimiter.middleware.js";

describe("IP Forensics, Log Filter Construction & Rate Limiter Hardening", () => {
    it("normalizes IPv4-mapped IPv6 addresses and ignores unverified X-Forwarded-For spoofing", () => {
        const req = {
            ip: "::ffff:198.51.100.77",
            headers: {
                "x-forwarded-for": "1.2.3.4, 5.6.7.8",
                "cf-connecting-ip": "::ffff:198.51.100.77",
                "user-agent": "Vitest",
            },
            socket: { remoteAddress: "::ffff:10.0.0.5" },
        };

        const details = getIpDetails(req);
        expect(details.clientIp).toBe("198.51.100.77");
        expect(details.cfConnectingIp).toBe("198.51.100.77");
        expect(authRateLimiterInstance.getClientIp(req)).toBe("198.51.100.77");
    });

    it("accurately classifies RFC 1918 private and loopback IPs vs public IPs", () => {
        expect(isLocalOrPrivateIp("127.0.0.1")).toBe(true);
        expect(isLocalOrPrivateIp("::ffff:192.168.1.10")).toBe(true);
        expect(isLocalOrPrivateIp("172.16.0.1")).toBe(true);
        expect(isLocalOrPrivateIp("172.32.0.1")).toBe(false);
        expect(isLocalOrPrivateIp("8.8.8.8")).toBe(false);
    });

    it("builds exact IPv4 / ::ffff: variants and boundary regexes in buildIpFilterCondition", () => {
        expect(buildIpFilterCondition("")).toBeNull();
        const cond = buildIpFilterCondition("10.0.0.1");
        expect(cond.$or).toHaveLength(5);
        expect(cond.$or[0]["ipAddress.clientIp"].$in).toEqual(["10.0.0.1", "::ffff:10.0.0.1"]);

        const boundaryRe = new RegExp(
            cond.$or[4]["ipAddress.xForwardedFor"].$regex,
            cond.$or[4]["ipAddress.xForwardedFor"].$options
        );
        expect(boundaryRe.test("203.0.113.5, 10.0.0.1")).toBe(true);
        expect(boundaryRe.test("10.0.0.10")).toBe(false);
    });
});
