import ApiResponse from "../utils/ApiResponse.js";
import logger from "../config/logger.config.js";

const errorResponseGenerator = (err) => {
    const error = { ...err };
    error.name = err.name;
    error.message = err.message;
    error.code = err.code;
    error.data = err.data || (err.cooldownSeconds ? { cooldownSeconds: err.cooldownSeconds } : null);

    let response = new ApiResponse(
        error.statusCode,
        error.data,
        error.message,
        error.redirect || null
    );

    if (error?.errorResponse?.code === 11000) {
        response = handleDuplicateKeyError(error);
    } else if (error.name === "ValidationError") {
        response = handleValidationError(error);
    } else if (error.name === "CastError") {
        response = handleCastError(error);
    } else if (error.name === "JsonWebTokenError") {
        response = handleJWTError(error);
    } else if (error.name === "TokenExpiredError") {
        response = handleTokenExpiredError(error);
    } else if (error.name === "SyntaxError" && (error.type === "entity.parse.failed" || error.status === 400)) {
        response = handleSyntaxError(error);
    } else if (error.name === "ReferenceError" || error.name === "TypeError" || error.name === "SyntaxError") {
        response = handleInternalRuntimeError(error);
    }

    if (err.code || error.code) {
        response.code = err.code || error.code;
    }

    return response;
};

const handleDuplicateKeyError = (err) => {
    const message = `Duplicate field value entered for ${Object.keys(err.errorResponse.keyValue)} `;
    return new ApiResponse(400, null, message);
};

const handleValidationError = (err) => {
    const errors = Object.values(err.errors).map((el) => el.message);
    const message = `Validation error: ${errors.join(". ")}`;
    return new ApiResponse(400, null, message);
};

const handleCastError = (err) => {
    const message = `Invalid ${err.path}: ${err.value}`;
    return new ApiResponse(400, null, message);
};

const handleJWTError = () => {
    const message = "Invalid token. Please log in again!";
    return new ApiResponse(401, null, message);
};

const handleTokenExpiredError = () => {
    const message = "Your token has expired! Please log in again.";
    return new ApiResponse(401, null, message);
};

const handleSyntaxError = () => {
    const message = "Malformed JSON request payload. Please check your request syntax.";
    return new ApiResponse(400, null, message);
};

const handleInternalRuntimeError = () => {
    const message = "Internal server error.";
    return new ApiResponse(500, null, message);
};

const errorHandler = (error, req, res, next) => {
    error.statusCode = error.statusCode || 500;
    error.status = error.status || "error";

    const response = errorResponseGenerator(error);
    const statusCodeToSend = response?.statusCode || error.statusCode || 500;

    // Preserve full unmodified diagnostics on res.locals for internal developer logs
    // while keeping external HTTP error responses safely sanitized.
    if (res && res.locals) {
        res.locals.__loggedError = {
            name: error.name || "Error",
            message: error.message || "Unknown error",
            code: error.code || response?.code || null,
            statusCode: statusCodeToSend,
            isOperational: Boolean(error.isOperational),
            requestId: req?.requestId || null,
            method: req?.method || null,
            url: req?.originalUrl || req?.url || null,
            route: req?.route?.path ? `${req.baseUrl || ""}${req.route.path}` : null,
            stack: error.stack || null,
            ...(error.errors && { validationErrors: error.errors }),
            ...(error.cause && { cause: String(error.cause?.message || error.cause) }),
        };
    }

    const reqContext = req ? `[${statusCodeToSend}] ${req.method} ${req.originalUrl || req.url}` : `[${statusCodeToSend}]`;
    const reqIdTag = req?.requestId ? ` (reqId=${req.requestId})` : "";
    const detailLine = `${reqContext}${reqIdTag} — ${error.name || "Error"}: ${error.message}`;
    logger.logMessage(
        "error",
        error.stack ? `${detailLine}\n${error.stack}` : detailLine,
        "SERVER"
    );
    console.error(error);

    const retryAfter = error.data?.retryAfter || error.retryAfter || error.data?.cooldownSeconds;
    if (retryAfter && typeof res.setHeader === "function") {
        res.setHeader("Retry-After", retryAfter);
    }

    res.status(statusCodeToSend).json(response);
};

export default errorHandler;
