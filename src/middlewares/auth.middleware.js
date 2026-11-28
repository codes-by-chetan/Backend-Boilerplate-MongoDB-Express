import jwt from "jsonwebtoken";
import models from "../models/index.js";
import asyncHandler from "../utils/asyncHandler.js";
import config from "../config/env.config.js";
import ApiError from "../utils/ApiError.js";
import httpStatus from "http-status";
import constants from "../constants/index.js";

/**
 * Middleware to authenticate a user using a JWT access token
 * @param {Request} req - The request object
 * @param {Response} res - The response object
 * @param {Function} next - The next middleware function    
 */
const authMiddleware = asyncHandler(async (req, res, next) => {
    const authHeader = req.headers["authorization"];
    const bearerToken = authHeader && authHeader.startsWith("Bearer ")
        ? authHeader.split(" ")[1]
        : (authHeader && authHeader.split(" ")[1]);
    const token = req.cookies?.accessToken || bearerToken;

    if (!token) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Access token is missing or invalid");
    }

    let decoded;
    try {
        decoded = jwt.verify(token, config.jwt.secret);
    } catch (err) {
        if (err.name === "TokenExpiredError" || err.message === "jwt expired") {
            throw new ApiError(httpStatus.UNAUTHORIZED, "Access token expired");
        }
        throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid access token");
    }

    const user = await models.User.findById(decoded?.id);
    if (!user) {
        throw new ApiError(httpStatus.NOT_FOUND, "User not found");
    } else if (user.status === constants.UserStatus.Inactive) {
        throw new ApiError(httpStatus.FORBIDDEN, "User is inactive");
    } else if (user.deleted) {
        throw new ApiError(httpStatus.FORBIDDEN, "User is deleted");
    }

    // Find the current session
    const session = user.sessions.find(
        (s) => s.tokenId === decoded.jti && s.isActive && s.expiresAt > new Date()
    );
    if (!session) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Session not found or expired");
    }

    // Set user and session details in req
    req.user = user;
    req.session = {
        tokenId: session.tokenId,
        keyId: session.keyId,
        deviceInfo: session.deviceInfo,
        ipAddress: session.ipAddress,
        loginAt: session.loginAt,
        expiresAt: session.expiresAt,
    };

    // Enforce email verification for non-admin users when enabled (exempt verification/session endpoints)
    const reqUrl = req.originalUrl || req.url || "";
    const isExemptUrl =
        reqUrl.includes("/auth/send-verification-email") ||
        reqUrl.includes("/auth/verify-email") ||
        reqUrl.includes("/auth/logout") ||
        reqUrl.includes("/auth/me") ||
        reqUrl.includes("/auth/refresh-user");

    if (
        config.security?.requireEmailVerification &&
        !isExemptUrl &&
        user.role !== constants.UserRoles.ADMIN &&
        !user.isEmailVerified
    ) {
        const err = new ApiError(
            httpStatus.FORBIDDEN,
            "Please verify your account first. An email verification link has been sent to your email address.",
            "EMAIL_NOT_VERIFIED"
        );
        throw err;
    }

    next();
});

/**
 * Middleware to authorize users by specific roles (RBAC)
 * @param {...string} allowedRoles
 */
export const authorize = (...allowedRoles) => (req, res, next) => {
    if (!req.user) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Authentication required");
    }

    if (!allowedRoles.includes(req.user.role)) {
        throw new ApiError(httpStatus.FORBIDDEN, "Access denied: insufficient permissions");
    }

    next();
};

/**
 * Optional authentication middleware: populates req.user and req.session if a valid active session token is present.
 */
export const optionalAuth = asyncHandler(async (req, res, next) => {
    const authHeader = req.headers["authorization"];
    const bearerToken = authHeader && authHeader.startsWith("Bearer ")
        ? authHeader.split(" ")[1]
        : (authHeader && authHeader.split(" ")[1]);
    const token = req.cookies?.accessToken || bearerToken;

    if (!token) {
        return next();
    }

    try {
        const decoded = jwt.verify(token, config.jwt.secret);
        const user = await models.User.findById(decoded?.id);
        if (user && user.status !== constants.UserStatus.Inactive && !user.deleted) {
            const session = user.sessions?.find(
                (s) => s.tokenId === decoded.jti && s.isActive && s.expiresAt > new Date()
            );
            if (session) {
                req.user = user;
                req.session = {
                    tokenId: session.tokenId,
                    keyId: session.keyId,
                    deviceInfo: session.deviceInfo,
                    ipAddress: session.ipAddress,
                    loginAt: session.loginAt,
                    expiresAt: session.expiresAt,
                };
            }
        }
    } catch (_) {
        // Continue as anonymous
    }

    next();
});

export { authMiddleware };
export default authMiddleware;