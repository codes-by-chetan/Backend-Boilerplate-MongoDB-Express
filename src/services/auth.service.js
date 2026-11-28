import constants from "../constants/index.js";
import ApiError from "../utils/ApiError.js";
import httpStatus from "http-status";
import userService from "./user.service.js";
import mailService from "./mail.service.js";
import jwt from "jsonwebtoken";
import config from "../config/env.config.js";
import models from "../models/index.js";
import { OAuth2Client } from "google-auth-library";
import axios from "axios";
import crypto from "crypto";
import { UAParser } from "ua-parser-js";
import getIpDetails from "../utils/getIpDetails.js";
import getIpGeoLocation from "../utils/geoIp.util.js";
import authRateLimiter from "../middlewares/authRateLimiter.middleware.js";
import logger from "../config/logger.config.js";
import { resolveClientAppUrl } from "../utils/urlHelper.js";
import { generateSecret, generateURI, verify as verifyTOTP } from "otplib";
import qrcode from "qrcode";

const googleClient = new OAuth2Client(config.google_client_id);

/**
 * Generates and dispatches a link-based email verification message.
 *
 * @param {Object} user - User mongoose document
 * @param {Object} [req] - Express request (for dynamic client origin resolution)
 * @returns {Promise<{ link: string }>}
 */
const sendVerificationEmail = async (user, req = null) => {
    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    user.emailVerificationToken = token;
    user.emailVerificationTokenExpiresAt = expiresAt;
    await user.save();

    const verificationLink = resolveClientAppUrl(req, `/verify-email?token=${token}`);
    await mailService.sendVerificationLinkEmail({
        to: user.email,
        name: user.fullName?.firstName || user.userName || "User",
        verificationLink,
    });

    return { link: verificationLink };
};

/**
 * Verifies a user's email address using the cryptographic verification token.
 *
 * @param {string} token
 * @returns {Promise<Object>} Updated user document
 */
const verifyEmailWithToken = async (token) => {
    if (!token || typeof token !== "string") {
        throw new ApiError(httpStatus.BAD_REQUEST, "Verification token is required.");
    }

    const user = await models.User.findOne({
        emailVerificationToken: token.trim(),
        emailVerificationTokenExpiresAt: { $gt: new Date() },
        deleted: { $ne: true },
    });

    if (!user) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "Verification link is invalid or has expired. Please request a new verification email."
        );
    }

    user.isEmailVerified = true;
    user.emailVerificationToken = null;
    user.emailVerificationTokenExpiresAt = null;
    await user.save();

    return user;
};

/**
 * Authenticates a user using email/username and password, with optional role enforcement.
 * Implements Layer 3 (Progressive Warnings, 3-Strike 24h Lockout, Threat Notification)
 * and Anti-Enumeration protections.
 *
 * @param {Object} req - The express request object containing credentials in req.body.
 * @param {Object} [options] - Additional login constraints (e.g. allowedRoles).
 * @returns {Promise<Object>} - Resolves to the access token, refresh token, and session metadata.
 */
const loginWithEmailAndPassword = async (req, options = {}) => {
    const credentials = req.body;

    if (!credentials.userName && !credentials.email) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "Username or Email is required for login."
        );
    }

    if (!credentials.password) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Password is required for login.");
    }

    const query = credentials.email
        ? { email: credentials.email.toLowerCase().trim() }
        : { userName: credentials.userName.toLowerCase().trim() };

    const user = await models.User.findOne(query);

    if (!user) {
        authRateLimiter.recordFailedAttempt(req);
        throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid email or password.");
    }

    if (user.status === constants.UserStatus.Inactive) {
        throw new ApiError(httpStatus.FORBIDDEN, "User account is inactive.");
    }

    if (user.deleted) {
        throw new ApiError(httpStatus.FORBIDDEN, "User account is deleted.");
    }

    // 1. Check if account is currently locked due to prior failed attempts
    if (user.isLocked()) {
        const remainingMs = new Date(user.lockUntil).getTime() - Date.now();
        const remainingHours = Math.ceil(remainingMs / (1000 * 60 * 60));
        const remainingMins = Math.ceil(remainingMs / (1000 * 60));
        const timeStr = remainingHours > 1 ? `${remainingHours} hours` : `${remainingMins} minute${remainingMins === 1 ? "" : "s"}`;
        const supportEmail = config.email?.from || config.email?.id || "support@example.com";

        throw new ApiError(
            httpStatus.FORBIDDEN,
            `Account has been temporarily locked due to consecutive failed login attempts. Please try again in ${timeStr} or use the self-service unlock link sent to your email.`,
            null,
            {
                isLocked: true,
                email: user.email,
                lockUntil: user.lockUntil,
                remainingHours,
                remainingMins,
                cooldownSeconds: 60,
                supportEmail,
            }
        );
    }

    // 2. Validate password
    const isPasswordValid = await user.isPasswordCorrect(credentials.password);

    if (!isPasswordValid) {
        authRateLimiter.recordFailedAttempt(req);
        const currentFailed = (user.failedLoginAttempts || 0) + 1;
        user.failedLoginAttempts = currentFailed;
        user.lastFailedLoginAt = new Date();
        user.lastFailedLoginIp = getIpDetails(req).clientIp;

        const maxAttempts = config.security?.maxLoginAttempts || 3;
        const lockoutHours = config.security?.lockoutDurationHours || 24;
        const supportEmail = config.email?.from || config.email?.id || "support@example.com";

        // 3. Threshold check for lockout
        if (currentFailed >= maxAttempts) {
            user.lockUntil = new Date(Date.now() + lockoutHours * 3600 * 1000);

            // Generate high-entropy 32-byte crypto tokens (1-hour validity)
            const unlockToken = crypto.randomBytes(32).toString("hex");
            const resetToken = crypto.randomBytes(32).toString("hex");
            const tokenExpiry = new Date(Date.now() + 3600 * 1000);

            user.unlockAccountToken = unlockToken;
            user.unlockAccountTokenExpiresAt = tokenExpiry;
            user.lastUnlockEmailSentAt = new Date();

            user.passwordResetToken = resetToken;
            user.passwordResetTokenExpiresAt = tokenExpiry;

            await user.save();

            // Extract forensics for threat notification
            let uaInfo = {};
            try {
                const parser = new UAParser(req.headers["user-agent"] || "");
                const ua = parser.getResult();
                uaInfo = {
                    browser: ua.browser.name || "Unknown Browser",
                    os: ua.os.name || "Unknown OS",
                    device: ua.device.type || "Desktop",
                };
            } catch (_) {}

            const clientIp = getIpDetails(req).clientIp || req.ip || "Unknown";
            const geo = await getIpGeoLocation(clientIp).catch(() => ({
                city: "Localhost / Gateway",
                region: "Internal Network",
                country: "Loopback",
            }));

            const forensicData = {
                ip: clientIp,
                browser: uaInfo.browser,
                os: uaInfo.os,
                device: uaInfo.device,
                city: geo.city || "Localhost / Gateway",
                region: geo.region || "Internal Network",
                country: geo.country || "Loopback",
            };

            // Dispatch intrusion alert email asynchronously
            const unlockLink = resolveClientAppUrl(req, `/unlock-account?token=${unlockToken}`);
            const resetPasswordLink = resolveClientAppUrl(req, `/reset-password?token=${resetToken}`);
            mailService
                .sendAccountLockoutAlertEmail(
                    user,
                    {
                        ...forensicData,
                        location: `${forensicData.city}, ${forensicData.region}, ${forensicData.country}`,
                        timestamp: new Date().toISOString(),
                    },
                    unlockLink,
                    resetPasswordLink
                )
                .catch((err) => {
                    logger.logMessage("warn", `Failed to dispatch lockout email to ${user.email}: ${err.message}`, "AUTH");
                });

            throw new ApiError(
                httpStatus.FORBIDDEN,
                `Account has been temporarily locked for ${lockoutHours} hours due to ${maxAttempts} consecutive failed password attempts. We have dispatched a security unlock link and instructions to your registered email address.`,
                null,
                {
                    isLocked: true,
                    email: user.email,
                    lockUntil: user.lockUntil,
                    remainingHours: lockoutHours,
                    remainingMins: lockoutHours * 60,
                    cooldownSeconds: 60,
                    supportEmail,
                }
            );
        }

        await user.save();
        const remainingAttempts = maxAttempts - currentFailed;

        throw new ApiError(
            httpStatus.UNAUTHORIZED,
            `Incorrect password. ${remainingAttempts} attempt${remainingAttempts === 1 ? "" : "s"} remaining before a ${lockoutHours}-hour account lockout.`,
            null,
            {
                isLocked: false,
                remainingAttempts,
                maxAttempts,
                failedAttempts: currentFailed,
            }
        );
    }

    // 4. Successful login: Reset IP attempt tracker, failed attempts and lockout timers
    authRateLimiter.clearFailedAttempts(req);
    if (user.failedLoginAttempts > 0 || user.lockUntil) {
        user.failedLoginAttempts = 0;
        user.lockUntil = null;
        user.unlockAccountToken = null;
        user.unlockAccountTokenExpiresAt = null;
        await user.save();
    }

    // Role enforcement
    if (options.allowedRoles && options.allowedRoles.length > 0) {
        if (!options.allowedRoles.includes(user.role)) {
            throw new ApiError(
                httpStatus.FORBIDDEN,
                "Access denied. Only users with the Admin role are authorized to log in to this portal."
            );
        }
    }

    // Step-up authentication: If 2FA is enabled, return 2FA challenge
    if (user.twoFactorEnabled) {
        const tempToken = jwt.sign(
            { id: user._id, type: "2fa_pending" },
            config.jwt.secret,
            { expiresIn: "5m" }
        );
        return {
            requires2FA: true,
            tempToken,
            message: "Two-factor authentication code required.",
        };
    }

    const tokens = await user.generateAuthTokens(req);
    return {
        ...tokens,
        user: {
            id: user._id,
            email: user.email,
            userName: user.userName,
            fullName: user.fullName,
            fullNameString: user.fullNameString,
            role: user.role,
            isEmailVerified: user.isEmailVerified,
        },
    };
};

/**
 * Initiates safe password reset with anti-enumeration protection and target-account 60s cooldown.
 * Implements Layer 2 (Email Cooldown) and Layer 5 (Safe Password Reset) of Blueprint.
 *
 * @param {string} email - Target account email
 * @param {Object} req - Express request
 * @returns {Promise<Object>} Success message and cooldown info
 */
const forgotPassword = async (email, req) => {
    const normalizedEmail = (email || "").toLowerCase().trim();
    const user = await models.User.findOne({
        email: normalizedEmail,
        deleted: { $ne: true },
    });

    const cooldownDuration = config.security?.emailCooldownSeconds || 60;

    // Anti-enumeration: Always return uniform success even if email does not exist
    if (!user) {
        return {
            message: "If an account exists with that email, a password reset link has been dispatched.",
            cooldownSeconds: cooldownDuration,
        };
    }

    // Layer 2: Target-Account Email Cooldown Guardrail
    if (user.lastPasswordResetEmailSentAt) {
        const elapsedMs = Date.now() - new Date(user.lastPasswordResetEmailSentAt).getTime();
        const cooldownMs = cooldownDuration * 1000;
        if (elapsedMs < cooldownMs) {
            const waitSecs = Math.ceil((cooldownMs - elapsedMs) / 1000);
            const err = new ApiError(
                httpStatus.TOO_MANY_REQUESTS,
                `Please wait ${waitSecs} second${waitSecs === 1 ? "" : "s"} before requesting another password reset link.`,
                null,
                { cooldownSeconds: waitSecs, retryAfter: waitSecs }
            );
            throw err;
        }
    }

    const resetToken = crypto.randomBytes(32).toString("hex");
    user.passwordResetToken = resetToken;
    user.passwordResetTokenExpiresAt = new Date(Date.now() + 3600 * 1000); // 1-hour expiration
    user.lastPasswordResetEmailSentAt = new Date();
    await user.save();

    const resetLink = resolveClientAppUrl(req, `/reset-password?token=${resetToken}`);
    mailService.sendPasswordResetEmail(user, resetLink).catch((err) => {
        console.error("Password reset email dispatch error:", err.message);
    });

    return {
        message: "If an account exists with that email, a password reset link has been dispatched.",
        cooldownSeconds: cooldownDuration,
    };
};

/**
 * Resets user password using a single-use cryptographic token.
 * Hashes password with bcrypt, clears token, resets lockout state, and revokes all active sessions.
 *
 * @param {string} token - The 64-character hex reset token
 * @param {string} newPassword - New password
 * @returns {Promise<Object>} Confirmation message
 */
const resetPassword = async (token, newPassword) => {
    if (!token) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Password reset token is required.");
    }

    const user = await models.User.findOne({
        passwordResetToken: token,
        passwordResetTokenExpiresAt: { $gt: new Date() },
        deleted: { $ne: true },
    });

    if (!user) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "Password reset token is invalid or has expired."
        );
    }

    // Set new password (pre-save hook will hash with bcrypt 10 rounds)
    user.password = newPassword;
    user.passwordResetToken = null;
    user.passwordResetTokenExpiresAt = null;
    user.lastPasswordResetEmailSentAt = null;

    // Clear any lockout status
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    user.unlockAccountToken = null;
    user.unlockAccountTokenExpiresAt = null;
    user.lastUnlockEmailSentAt = null;

    // Security best practice: Revoke all active sessions across all devices
    user.sessions = [];

    await user.save();

    return {
        message: "Password has been successfully updated. All active sessions have been invalidated. Please log in with your new password.",
    };
};

/**
 * Requests a self-service account unlock email with target cooldown protection.
 * Implements Layer 4 of Security Blueprint.
 *
 * @param {string} email - Account email
 * @param {Object} req - Express request
 * @returns {Promise<Object>} Cooldown and dispatch status
 */
const requestUnlock = async (identifier, req) => {
    const rawIdentifier = (identifier || "").trim();
    if (!rawIdentifier) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Email or username is required.");
    }

    const user = await models.User.findOne({
        $or: [
            { email: rawIdentifier.toLowerCase() },
            { userName: rawIdentifier.toLowerCase() },
        ],
        deleted: { $ne: true },
    });

    const cooldownDuration = config.security?.emailCooldownSeconds || 60;

    // Anti-enumeration: return uniform response if user does not exist
    if (!user) {
        return {
            message: "If an account exists and is locked, an unlock link has been dispatched.",
            cooldownSeconds: cooldownDuration,
        };
    }

    if (!user.isLocked()) {
        return {
            message: "This account is not currently locked. You can proceed to sign in.",
            isLocked: false,
        };
    }

    // Target-Account Cooldown check
    if (user.lastUnlockEmailSentAt) {
        const elapsedMs = Date.now() - new Date(user.lastUnlockEmailSentAt).getTime();
        const cooldownMs = cooldownDuration * 1000;
        if (elapsedMs < cooldownMs) {
            const waitSecs = Math.ceil((cooldownMs - elapsedMs) / 1000);
            const err = new ApiError(
                httpStatus.TOO_MANY_REQUESTS,
                `Please wait ${waitSecs} second${waitSecs === 1 ? "" : "s"} before requesting another unlock link.`,
                null,
                { cooldownSeconds: waitSecs, retryAfter: waitSecs }
            );
            throw err;
        }
    }

    const unlockToken = crypto.randomBytes(32).toString("hex");
    user.unlockAccountToken = unlockToken;
    user.unlockAccountTokenExpiresAt = new Date(Date.now() + 3600 * 1000);
    user.lastUnlockEmailSentAt = new Date();
    await user.save();

    const unlockLink = resolveClientAppUrl(req, `/unlock-account?token=${unlockToken}`);
    mailService.sendAccountUnlockEmail(user, unlockLink).catch((err) => {
        console.error("Unlock email dispatch error:", err.message);
    });

    return {
        message: "An account unlock link has been dispatched to your email address.",
        cooldownSeconds: cooldownDuration,
        isLocked: true,
    };
};

/**
 * Validates cryptographic unlock token and atomically clears lockout state.
 *
 * @param {string} token - 64-character hex unlock token
 * @returns {Promise<Object>} Status and user info
 */
const unlockAccount = async (token) => {
    if (!token) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Unlock token is required.");
    }

    const user = await models.User.findOne({
        unlockAccountToken: token,
        unlockAccountTokenExpiresAt: { $gt: new Date() },
        deleted: { $ne: true },
    });

    if (!user) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "Unlock token is invalid or has expired."
        );
    }

    await user.unlockAccount();

    return {
        message: "Account has been unlocked successfully. You may now sign in.",
        email: user.email,
    };
};

/**
 * Finds or creates an OAuth user, marks email verified, and issues auth tokens.
 */
const findOrCreateOAuthUser = async (userData, req) => {
    const normalizedEmail = userData.email ? userData.email.toLowerCase().trim() : null;

    let user = await models.User.findOne({
        oauthId: userData.oauthId,
        oauthProvider: userData.oauthProvider,
        deleted: { $ne: true },
    }).populate("profile");

    if (!user && normalizedEmail) {
        user = await models.User.findOne({
            email: normalizedEmail,
            deleted: { $ne: true },
        }).populate("profile");
    }

    if (user) {
        if (user.status === constants.UserStatus.Inactive) {
            throw new ApiError(httpStatus.UNAUTHORIZED, "User account is inactive.");
        }
        user.oauthId = userData.oauthId;
        user.oauthProvider = userData.oauthProvider;
        user.isEmailVerified = true;
        await user.save();
    } else {
        let baseUserName = (normalizedEmail?.split("@")[0] || "user")
            .replace(/[^a-zA-Z0-9_]/g, "")
            .toLowerCase();
        if (!baseUserName || baseUserName.length < 3) {
            baseUserName = `user_${Date.now().toString().slice(-4)}`;
        }
        let uniqueUserName = baseUserName;
        let counter = 1;
        while (await models.User.isUserNameTaken(uniqueUserName)) {
            uniqueUserName = `${baseUserName}${counter++}`;
        }

        user = await userService.createUser({
            userName: uniqueUserName,
            fullName: userData.fullName,
            email: normalizedEmail,
            oauthId: userData.oauthId,
            oauthProvider: userData.oauthProvider,
            role: constants.UserRoles.USER,
            status: constants.UserStatus.Active,
        });
        user.isEmailVerified = true;
        await user.save();
        await user.populate("profile");
    }

    if (user.profile && userData.avatar && (!user.profile.avatar || !user.profile.avatar.url)) {
        user.profile.avatar = {
            publicId: `oauth_${userData.oauthProvider || "social"}`,
            url: typeof userData.avatar === "string" ? userData.avatar : userData.avatar.url || "",
        };
        await user.profile.save().catch(() => {});
    }

    const authTokens = await user.generateAuthTokens(req);
    const chosenFields = {
        id: user._id,
        userName: user.userName,
        fullName: user.fullName,
        email: user.email,
        contactNumber: user.contactNumber,
        role: user.role,
        fullNameString: user.fullNameString,
        isEmailVerified: user.isEmailVerified,
        avatar: user?.profile?.avatar,
    };
    return { user: chosenFields, ...authTokens };
};

/**
 * Exchanges a Google OAuth 2.0 authorization code for tokens and signs in the user.
 */
const exchangeGoogleCode = async (code, redirectUri, req) => {
    if (!config.google?.clientId || !config.google?.clientSecret) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "Google OAuth is not configured on the server."
        );
    }

    try {
        const params = new URLSearchParams({
            code,
            client_id: config.google.clientId,
            client_secret: config.google.clientSecret,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
        });

        const tokenResponse = await axios.post("https://oauth2.googleapis.com/token", params.toString(), {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
        });

        const { access_token } = tokenResponse.data;
        const userinfoResponse = await axios.get("https://www.googleapis.com/oauth2/v3/userinfo", {
            headers: { Authorization: `Bearer ${access_token}` },
        });

        const gUser = userinfoResponse.data;
        return await findOrCreateOAuthUser(
            {
                oauthId: gUser.sub,
                oauthProvider: "google",
                email: gUser.email?.toLowerCase(),
                fullName: {
                    firstName: gUser.given_name || gUser.name || "Google",
                    lastName: gUser.family_name || "User",
                },
                avatar: gUser.picture || "",
            },
            req
        );
    } catch (error) {
        if (error instanceof ApiError) throw error;
        const errData = error.response?.data;
        const detail =
            (typeof errData === "object" ? errData?.error_description || errData?.error : null) || error.message;
        logger.logMessage("error", `Google OAuth code exchange failed: ${detail}`, "AUTH");
        throw new ApiError(httpStatus.UNAUTHORIZED, `Google OAuth verification failed: ${detail}`);
    }
};

/**
 * Exchanges a GitHub OAuth 2.0 authorization code for tokens and signs in the user.
 */
const exchangeGithubCode = async (code, redirectUri, req) => {
    if (!config.github?.clientId || !config.github?.clientSecret) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "GitHub OAuth is not configured on the server."
        );
    }

    try {
        const tokenResponse = await axios.post(
            "https://github.com/login/oauth/access_token",
            {
                client_id: config.github.clientId,
                client_secret: config.github.clientSecret,
                code,
                redirect_uri: redirectUri,
            },
            { headers: { Accept: "application/json" } }
        );

        if (tokenResponse.data.error) {
            throw new Error(tokenResponse.data.error_description || tokenResponse.data.error);
        }

        const accessToken = tokenResponse.data.access_token;
        const ghUserResponse = await axios.get("https://api.github.com/user", {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "User-Agent": "Express-Boilerplate-OAuth",
            },
        });
        const ghUser = ghUserResponse.data;

        let email = ghUser.email;
        if (!email) {
            try {
                const emailsRes = await axios.get("https://api.github.com/user/emails", {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        "User-Agent": "Express-Boilerplate-OAuth",
                    },
                });
                const primaryEmailObj =
                    emailsRes.data.find((e) => e.primary && e.verified) ||
                    emailsRes.data.find((e) => e.verified) ||
                    emailsRes.data[0];
                if (primaryEmailObj) email = primaryEmailObj.email;
            } catch (_) {}
        }
        if (!email) {
            email = `${ghUser.login}@github.oauth`;
        }

        const nameParts = (ghUser.name || ghUser.login || "GitHub User").split(" ");
        return await findOrCreateOAuthUser(
            {
                oauthId: String(ghUser.id),
                oauthProvider: "github",
                email: email.toLowerCase(),
                fullName: {
                    firstName: nameParts[0] || "User",
                    lastName: nameParts.slice(1).join(" ") || "User",
                },
                avatar: ghUser.avatar_url || "",
            },
            req
        );
    } catch (error) {
        if (error instanceof ApiError) throw error;
        const errData = error.response?.data;
        const detail =
            (typeof errData === "object" ? errData?.error_description || errData?.error : null) || error.message;
        logger.logMessage("error", `GitHub OAuth code exchange failed: ${detail}`, "AUTH");
        throw new ApiError(httpStatus.UNAUTHORIZED, `GitHub OAuth verification failed: ${detail}`);
    }
};

/**
 * Verifies a third-party social login token (Google / GitHub / Facebook) and returns JWT tokens for the user.
 *
 * @param {string} provider - The provider ("google" | "github" | "facebook").
 * @param {string} token - The provider's access/id token.
 * @param {Object} req - The express request object.
 * @returns {Promise<Object>} - Resolves to user data and access tokens.
 */
const verifySocialToken = async (provider, token, req) => {
    let userData;

    if (provider === "google") {
        try {
            const ticket = await googleClient.verifyIdToken({
                idToken: token,
                audience: config.google_client_id,
            });
            const payload = ticket.getPayload();
            if (!payload) {
                throw new ApiError(
                    httpStatus.UNAUTHORIZED,
                    "Invalid Google ID token."
                );
            }
            userData = {
                oauthId: payload.sub,
                oauthProvider: "google",
                email: payload.email?.toLowerCase(),
                fullName: {
                    firstName: payload.given_name || "User",
                    lastName: payload.family_name || "User",
                },
                avatar: payload.picture || "",
            };
        } catch (error) {
            logger.logMessage("error", `Google token verification error: ${error.message}`, "AUTH");
            throw new ApiError(
                httpStatus.UNAUTHORIZED,
                "Google token verification failed."
            );
        }
    } else if (provider === "github") {
        try {
            const ghUserRes = await axios.get("https://api.github.com/user", {
                headers: {
                    Authorization: `Bearer ${token}`,
                    "User-Agent": "Express-Boilerplate-OAuth",
                },
            });
            const ghUser = ghUserRes.data;
            let email = ghUser.email;
            if (!email) {
                try {
                    const emailsRes = await axios.get("https://api.github.com/user/emails", {
                        headers: {
                            Authorization: `Bearer ${token}`,
                            "User-Agent": "Express-Boilerplate-OAuth",
                        },
                    });
                    const primaryEmailObj = emailsRes.data.find((e) => e.primary) || emailsRes.data[0];
                    if (primaryEmailObj) email = primaryEmailObj.email;
                } catch (_) {}
            }
            if (!email) {
                email = `${ghUser.login}@github.oauth`;
            }

            const nameParts = (ghUser.name || ghUser.login || "GitHub User").split(" ");
            userData = {
                oauthId: String(ghUser.id),
                oauthProvider: "github",
                email: email.toLowerCase(),
                fullName: {
                    firstName: nameParts[0] || "User",
                    lastName: nameParts.slice(1).join(" ") || "User",
                },
                avatar: ghUser.avatar_url || "",
            };
        } catch (error) {
            logger.logMessage("error", `GitHub token verification error: ${error.message}`, "AUTH");
            throw new ApiError(
                httpStatus.UNAUTHORIZED,
                "GitHub token verification failed."
            );
        }
    } else if (provider === "facebook") {
        try {
            const response = await axios.get(
                `https://graph.facebook.com/me?fields=id,email,first_name,last_name&access_token=${token}`
            );
            const fbData = response.data;
            if (!fbData.id) {
                throw new ApiError(
                    httpStatus.UNAUTHORIZED,
                    "Invalid Facebook access token."
                );
            }
            userData = {
                oauthId: fbData.id,
                oauthProvider: "facebook",
                email: fbData.email?.toLowerCase(),
                fullName: {
                    firstName: fbData.first_name || "User",
                    lastName: fbData.last_name || "User",
                },
            };
        } catch (error) {
            logger.logMessage("error", `Facebook token verification error: ${error.message}`, "AUTH");
            throw new ApiError(
                httpStatus.UNAUTHORIZED,
                "Facebook token verification failed."
            );
        }
    } else {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            `Unsupported OAuth provider: ${provider}`
        );
    }

    return findOrCreateOAuthUser(userData, req);
};

/**
 * Registers a new user and dispatches verification email for non-admin accounts.
 *
 * @param {Object} userDetails - The registration payload.
 * @param {Object} [req] - Express request (used to build verification link origin)
 * @returns {Promise<Object>} - Resolves to the registered user populated with profile.
 */
const registerUser = async (userDetails, req = null) => {
    const user = await userService.createUser(userDetails);

    if (user.role === constants.UserRoles.ADMIN) {
        user.isEmailVerified = true;
        await user.save();
    } else if (config.security?.requireEmailVerification !== false) {
        sendVerificationEmail(user, req).catch((err) => {
            logger.logMessage("warn", `Verification email dispatch notice: ${err.message}`, "AUTH");
        });
    }

    return user.populate("profile");
};

/**
 * Changes user password after validating old password.
 *
 * @param {string} oldPassword - The current password.
 * @param {string} newPassword - The new password.
 * @param {string} userId - The user ID.
 */
const changeUserPassword = async (oldPassword, newPassword, userId) => {
    const user = await userService.findUserById(userId);

    if (!user) {
        throw new ApiError(httpStatus.NOT_FOUND, "User not found.");
    }

    const isPasswordCorrect = await user.isPasswordCorrect(oldPassword);

    if (!isPasswordCorrect) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Current password is incorrect.");
    }

    user.password = newPassword;
    await user.save();
};

/**
 * Refreshes auth tokens using a valid refresh token.
 * Implements token rotation by revoking the old session and generating a new token pair.
 *
 * @param {string} refreshToken - The refresh token provided in cookie or body.
 * @param {Object} req - The express request object.
 * @returns {Promise<Object>} - Resolves to the rotated access and refresh tokens.
 */
const refreshAuthTokens = async (refreshToken, req) => {
    if (!refreshToken) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Refresh token is required.");
    }

    // 1. Verify token signature and validate active session
    const { user, decoded } = await models.User.verifyRefreshToken(refreshToken);

    // 2. Revoke the old session (atomic rotation)
    await models.User.revokeSession(user._id, decoded.jti);

    // 3. Generate new token pair and record new active session
    const newTokens = await user.generateAuthTokens(req);

    return {
        ...newTokens,
        user: {
            id: user._id,
            email: user.email,
            userName: user.userName,
            fullName: user.fullName,
            fullNameString: user.fullNameString,
            role: user.role,
        },
    };
};

const refreshAuthToken = refreshAuthTokens;

/**
 * Logs out a user by revoking the active session associated with the JWT.
 *
 * @param {string} userId - The user ID.
 * @param {string} token - The access token or refresh token to revoke.
 */
const logout = async (userId, token) => {
    if (!token) return;
    try {
        let tokenId = token;
        try {
            const decoded = jwt.decode(token);
            if (decoded?.jti) {
                tokenId = decoded.jti;
            }
        } catch (_) {}

        await models.User.revokeSession(userId, tokenId);
    } catch (error) {
        if (error instanceof jwt.JsonWebTokenError) {
            throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid token.");
        }
        throw error;
    }
};

/**
 * Logs out user from all devices by revoking all active sessions.
 *
 * @param {string} userId - The user ID.
 */
const logoutAll = async (userId) => {
    await models.User.revokeAllSessions(userId);
};

/**
 * Generates a new TOTP secret and QR code for setting up 2FA.
 */
const generate2FA = async (userId) => {
    const user = await models.User.findById(userId);
    if (!user) {
        throw new ApiError(httpStatus.NOT_FOUND, "User not found.");
    }

    const secret = generateSecret();
    const appName = "ExpressSentinel";
    const otpauth = generateURI({ secret, label: user.email, issuer: appName });
    const qrCodeDataUrl = await qrcode.toDataURL(otpauth);

    user.twoFactorSecret = secret;
    await user.save();

    return {
        secret,
        qrCode: qrCodeDataUrl,
        otpauth,
    };
};

/**
 * Validates initial TOTP code to confirm activation and generates 8 recovery codes.
 */
const enable2FA = async (userId, totpCode) => {
    const user = await models.User.findById(userId).select("+twoFactorSecret");
    if (!user) {
        throw new ApiError(httpStatus.NOT_FOUND, "User not found.");
    }

    if (!user.twoFactorSecret) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "2FA setup has not been initialized. Please call /2fa/generate first."
        );
    }

    let isValid = false;
    try {
        const verifyResult = await verifyTOTP({
            token: totpCode.toString().trim(),
            secret: user.twoFactorSecret,
        });
        isValid = verifyResult?.valid === true;
    } catch (_) {}

    if (!isValid) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "Invalid 6-digit TOTP code. Please check your authenticator app."
        );
    }

    const recoveryCodes = Array.from({ length: 8 }, () =>
        crypto.randomBytes(4).toString("hex").toUpperCase()
    );

    user.twoFactorEnabled = true;
    user.twoFactorRecoveryCodes = recoveryCodes.map((code) => ({ code, used: false }));
    await user.save();

    return {
        message: "Two-factor authentication has been enabled successfully.",
        recoveryCodes,
    };
};

/**
 * Disables 2FA after validating user's current password.
 */
const disable2FA = async (userId, password, totpCode) => {
    const user = await models.User.findById(userId).select("+twoFactorSecret");
    if (!user) {
        throw new ApiError(httpStatus.NOT_FOUND, "User not found.");
    }

    if (!user.twoFactorEnabled) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Two-factor authentication is not enabled.");
    }

    const isPasswordValid = await user.isPasswordCorrect(password);
    if (!isPasswordValid) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Incorrect password. Cannot disable 2FA.");
    }

    if (totpCode) {
        let isValid = false;
        try {
            const verifyResult = await verifyTOTP({
                token: totpCode.toString().trim(),
                secret: user.twoFactorSecret,
            });
            isValid = verifyResult?.valid === true;
        } catch (_) {}

        if (!isValid) {
            throw new ApiError(httpStatus.BAD_REQUEST, "Invalid TOTP code.");
        }
    }

    user.twoFactorEnabled = false;
    user.twoFactorSecret = null;
    user.twoFactorRecoveryCodes = [];
    await user.save();

    return {
        message: "Two-factor authentication has been disabled successfully.",
    };
};

/**
 * Completes 2FA login challenge using TOTP code or emergency recovery code.
 */
const verify2FALogin = async (tempToken, code, req) => {
    if (!tempToken || !code) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Temporary token and 2FA code are required.");
    }

    let decoded;
    try {
        decoded = jwt.verify(tempToken, config.jwt.secret);
        if (decoded.type !== "2fa_pending") {
            throw new Error("Invalid token type");
        }
    } catch (_) {
        throw new ApiError(
            httpStatus.UNAUTHORIZED,
            "2FA verification session has expired. Please sign in again."
        );
    }

    const user = await models.User.findById(decoded.id).select("+twoFactorSecret");
    if (!user || !user.twoFactorEnabled) {
        throw new ApiError(httpStatus.BAD_REQUEST, "2FA is not enabled for this user.");
    }

    let isTotpValid = false;
    try {
        const verifyResult = await verifyTOTP({
            token: code.toString().trim(),
            secret: user.twoFactorSecret,
        });
        isTotpValid = verifyResult?.valid === true;
    } catch (_) {}

    let usedRecoveryCode = false;

    if (!isTotpValid) {
        const cleanCode = code.toString().trim().toUpperCase();
        const matchedRecovery = user.twoFactorRecoveryCodes.find(
            (rc) => rc.code === cleanCode && !rc.used
        );

        if (matchedRecovery) {
            matchedRecovery.used = true;
            usedRecoveryCode = true;
            await user.save();
        } else {
            authRateLimiter.recordFailedAttempt(req);
            throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid 2FA code or recovery code.");
        }
    }

    authRateLimiter.clearFailedAttempts(req);
    const tokens = await user.generateAuthTokens(req);
    return {
        ...tokens,
        usedRecoveryCode,
        user: {
            id: user._id,
            email: user.email,
            userName: user.userName,
            role: user.role,
            fullName: user.fullName,
            fullNameString: user.fullNameString,
            twoFactorEnabled: user.twoFactorEnabled,
            isEmailVerified: user.isEmailVerified,
        },
    };
};

const authService = {
    loginWithEmailAndPassword,
    forgotPassword,
    resetPassword,
    requestUnlock,
    unlockAccount,
    refreshAuthToken,
    refreshAuthTokens,
    verifySocialToken,
    exchangeGoogleCode,
    exchangeGithubCode,
    findOrCreateOAuthUser,
    sendVerificationEmail,
    verifyEmailWithToken,
    registerUser,
    changeUserPassword,
    logout,
    logoutAll,
    generate2FA,
    enable2FA,
    disable2FA,
    verify2FALogin,
};

export default authService;
