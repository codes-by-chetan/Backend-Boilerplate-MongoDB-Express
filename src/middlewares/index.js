import authMiddleware, { authorize, optionalAuth } from "./auth.middleware.js";
import dbLogger from "./dbLogger.middleware.js";
import errorHandler from "./errorHandler.middleware.js";
import { upload, memoryUpload } from "./multer.middleware.js";
import requestLoggerMiddleware from "./requestLogger.middleware.js";
import userMiddleware from "./user.middleware.js";
import validate from "./validate.js";
import authRateLimiter, {
    loginLimiter,
    adminLoginLimiter,
    registerLimiter,
    forgotPasswordLimiter,
    unlockLimiter,
    resetPasswordLimiter,
} from "./authRateLimiter.middleware.js";
import sanitizeInputs from "./sanitize.middleware.js";
import securityShieldMiddleware, { envDecoyMiddleware } from "./securityShield.middleware.js";

const middlewares = {
    dbLogger,
    errorHandler,
    requestLoggerMiddleware,
    authMiddleware,
    authorize,
    optionalAuth,
    validate,
    upload,
    memoryUpload,
    userMiddleware,
    authRateLimiter,
    sanitizeInputs,
    securityShieldMiddleware,
    envDecoyMiddleware,
    rateLimiters: {
        login: loginLimiter,
        adminLogin: adminLoginLimiter,
        register: registerLimiter,
        forgotPassword: forgotPasswordLimiter,
        unlock: unlockLimiter,
        resetPassword: resetPasswordLimiter,
    },
};

export {
    authMiddleware,
    authorize,
    optionalAuth,
    dbLogger,
    errorHandler,
    requestLoggerMiddleware,
    userMiddleware,
    validate,
    upload,
    memoryUpload,
    authRateLimiter,
    sanitizeInputs,
    securityShieldMiddleware,
    envDecoyMiddleware,
    loginLimiter,
    adminLoginLimiter,
    registerLimiter,
    forgotPasswordLimiter,
    unlockLimiter,
    resetPasswordLimiter,
};

export default middlewares;
