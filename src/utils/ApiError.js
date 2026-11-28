export default class ApiError extends Error {
    /**
     * Creates an instance of ApiError.
     *
     * @constructor
     * @param {number} statusCode - The HTTP status code of the error.
     * @param {string} message - The error message.
     * @param {string|null} [codeOrRedirect=null] - Optional error code or redirect URL.
     * @param {any} [data=null] - Optional error data payload (e.g. cooldownSeconds, retryAfter).
     */
    constructor(statusCode, message, codeOrRedirect = null, data = null) {
        super(message);
        if (
            codeOrRedirect &&
            typeof codeOrRedirect === "string" &&
            !codeOrRedirect.startsWith("http") &&
            !codeOrRedirect.startsWith("/")
        ) {
            this.code = codeOrRedirect;
            this.redirect = null;
        } else {
            this.code = null;
            this.redirect = codeOrRedirect;
        }
        this.statusCode = statusCode;
        this.status = statusCode >= 400 && statusCode < 500 ? "Failed" : "Error";
        this.isOperational = true;
        this.data = data;
        Error.captureStackTrace(this, this.constructor);
    }
}
