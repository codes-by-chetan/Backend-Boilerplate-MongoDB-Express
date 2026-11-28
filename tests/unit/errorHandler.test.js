import { describe, it, expect } from "vitest";
import errorHandler from "../../src/middlewares/errorHandler.middleware.js";
import ApiError from "../../src/utils/ApiError.js";

const createMockRes = () => {
    const res = {
        statusCode: 200,
        headers: {},
        locals: {},
        body: null,
        setHeader(k, v) {
            this.headers[k] = v;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    return res;
};

const sampleReq = {
    method: "POST",
    originalUrl: "/api/test/resource",
    requestId: "req-err-1",
    baseUrl: "/api/test",
    route: { path: "/resource" },
};

describe("Central Error Handler Middleware", () => {
    it("maps Mongoose CastError to HTTP 400 and preserves unmodified diagnostics in res.locals.__loggedError", () => {
        const castErr = new Error("Cast to ObjectId failed");
        castErr.name = "CastError";
        castErr.path = "_id";
        castErr.value = "invalid-id";

        const res = createMockRes();
        errorHandler(castErr, sampleReq, res, () => {});

        expect(res.statusCode).toBe(400);
        expect(res.body.statusCode).toBe(400);
        expect(res.body.message).toContain("Invalid _id: invalid-id");
        expect(res.locals.__loggedError).toBeDefined();
        expect(res.locals.__loggedError.name).toBe("CastError");
        expect(res.locals.__loggedError.route).toBe("/api/test/resource");
    });

    it("distinguishes malformed JSON body SyntaxError (400) from internal runtime TypeError/SyntaxError (500)", () => {
        const parseErr = new SyntaxError("Unexpected token");
        parseErr.type = "entity.parse.failed";
        parseErr.status = 400;
        const parseRes = createMockRes();
        errorHandler(parseErr, sampleReq, parseRes, () => {});
        expect(parseRes.statusCode).toBe(400);
        expect(parseRes.body.message).toContain("Malformed JSON request payload");

        const internalTypeErr = new TypeError("Cannot read properties of undefined (reading 'foo')");
        const typeRes = createMockRes();
        errorHandler(internalTypeErr, sampleReq, typeRes, () => {});
        expect(typeRes.statusCode).toBe(500);
        expect(typeRes.body.message).toBe("Internal server error.");
        expect(typeRes.locals.__loggedError.message).toContain("Cannot read properties");
    });

    it("preserves ApiError custom code, redirect, data, and Retry-After header", () => {
        const apiErr = new ApiError(403, "Verify email first.", "EMAIL_NOT_VERIFIED", { cooldownSeconds: 45 });
        const res = createMockRes();
        errorHandler(apiErr, sampleReq, res, () => {});

        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe("EMAIL_NOT_VERIFIED");
        expect(res.headers["Retry-After"]).toBe(45);

        const redirectErr = new ApiError(302, "Moved", "https://example.com/next");
        expect(redirectErr.redirect).toBe("https://example.com/next");
        expect(redirectErr.code).toBeNull();
    });
});
