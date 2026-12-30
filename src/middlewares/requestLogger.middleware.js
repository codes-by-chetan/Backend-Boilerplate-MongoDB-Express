import jwt from "jsonwebtoken";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import httpStatus from "http-status";
import onFinished from "on-finished";
import RequestLog from "./../models/requestLogs.model.js";
import config from "../config/env.config.js";
import getIpDetails from "../utils/getIpDetails.js";
import { recordRequestStart, recordRequestFinish } from "../sockets/socket.js";
import { secureSanitize } from "../utils/crypto.util.js";
import { resolveRequestOrigin, parseClientBrowserInfo } from "../utils/requestContext.util.js";
import {
    classifySecurityThreat,
    getSuspiciousReasonLabel,
} from "./securityShield.middleware.js";

const FILE_STREAM_CONTENT_TYPE_RE =
    /^(?:application\/(?:pdf|octet-stream|zip|gzip|x-tar|x-gzip|vnd\.|msword|javascript)|text\/(?:html|csv|css|javascript|xml)|application\/xml|image\/|video\/|audio\/|font\/)/i;

const TEXT_DOCUMENT_CONTENT_TYPE_RE =
    /^(?:text\/(?:html|csv|xml)|application\/(?:xml|xhtml\+xml|pdf|octet-stream)|image\/svg\+xml)/i;

/**
 * Extracts a sanitized basename from a Content-Disposition header if present.
 */
export const parseContentDispositionFilename = (headerValue) => {
    if (!headerValue || typeof headerValue !== "string") return null;
    const extMatch = headerValue.match(/filename\*\s*=\s*(?:UTF-8'')?([^;\r\n]+)/i);
    if (extMatch && extMatch[1]) {
        const raw = extMatch[1].trim().replace(/^["']|["']$/g, "");
        try {
            return path.basename(decodeURIComponent(raw));
        } catch {
            return path.basename(raw);
        }
    }
    const basicMatch = headerValue.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
    const matched = basicMatch?.[1] || basicMatch?.[2];
    return matched ? path.basename(matched.trim()) : null;
};

const toSafeRelativePath = (resolvedPath) => {
    if (!resolvedPath) return null;
    try {
        const cwd = path.resolve(process.cwd());
        const abs = path.resolve(resolvedPath);
        const rel = path.relative(cwd, abs);
        if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
            return rel.replace(/\\/g, "/");
        }
    } catch {
        // Ignore path resolution errors
    }
    return null;
};

/**
 * Builds structured metadata for responses backed by files, downloads, static assets,
 * binary Buffers, or document streams so RequestLog.responseBody is informative instead of null.
 */
export const buildFileResponseMetadata = ({
    filePath = null,
    downloadName = null,
    stat = null,
    body = null,
    res = null,
    req = null,
    deliveryMethod = "file",
} = {}) => {
    const headers = res && typeof res.getHeaders === "function" ? res.getHeaders() : {};
    const contentDisposition = headers["content-disposition"] ? String(headers["content-disposition"]) : null;
    const contentType = headers["content-type"] ? String(headers["content-type"]) : null;
    const headerLength = headers["content-length"] !== undefined ? Number(headers["content-length"]) : null;
    const etag = headers.etag ? String(headers.etag) : null;
    const headerLastModified = headers["last-modified"] ? String(headers["last-modified"]) : null;
    const checksumSha256 =
        headers["x-sha256"] || headers["x-checksum-sha256"]
            ? String(headers["x-sha256"] || headers["x-checksum-sha256"])
            : null;

    let resolvedPath = null;
    if (filePath && typeof filePath === "string") {
        resolvedPath = filePath;
    }

    let fileStat = stat || null;
    if (!fileStat && resolvedPath) {
        try {
            fileStat = fs.statSync(resolvedPath);
        } catch {
            fileStat = null;
        }
    }

    const cleanUrl = String(req?.originalUrl || req?.url || "").split("?")[0];
    const dispositionFileName = parseContentDispositionFilename(contentDisposition);
    const urlBasename = cleanUrl && path.extname(cleanUrl) ? path.basename(cleanUrl) : null;
    const fileName =
        (downloadName ? path.basename(downloadName) : null) ||
        dispositionFileName ||
        (resolvedPath ? path.basename(resolvedPath) : null) ||
        urlBasename ||
        null;

    const extension = fileName ? path.extname(fileName).toLowerCase() || null : null;
    const relativePath = toSafeRelativePath(resolvedPath);

    let sizeBytes = null;
    if (Buffer.isBuffer(body) || ArrayBuffer.isView(body)) {
        sizeBytes = body.byteLength;
    } else if (typeof body === "string") {
        sizeBytes = Buffer.byteLength(body, "utf8");
    } else if (fileStat && typeof fileStat.size === "number") {
        sizeBytes = fileStat.size;
    } else if (Number.isFinite(headerLength)) {
        sizeBytes = headerLength;
    }

    const lastModified =
        fileStat?.mtime instanceof Date ? fileStat.mtime.toISOString() : headerLastModified;

    return {
        _fileResponse: true,
        deliveryMethod,
        ...(fileName && { fileName }),
        ...(extension && { extension }),
        ...(relativePath && { relativePath }),
        ...(contentType && { contentType }),
        ...(contentDisposition && { contentDisposition }),
        ...(sizeBytes !== null && { sizeBytes }),
        ...(lastModified && { lastModified }),
        ...(etag && { etag }),
        ...(checksumSha256 && { checksumSha256 }),
    };
};

/**
 * Resolves the sanitized responseBody payload to store in RequestLog, enriching file/stream/binary
 * responses with structured metadata instead of logging null or raw Buffer byte arrays.
 */
export const resolveLogResponseBody = ({
    url = "",
    responseData = null,
    capturedFileMeta = null,
    res = null,
    req = null,
    isError = false,
    encryptionKey,
} = {}) => {
    if (url.includes("/api/logs/db-request-logs")) {
        return {
            _omitted: true,
            description: "Response logs omitted from RequestLog to prevent recursive bloat",
            logCount: responseData?.data?.logs?.length || 0,
            logIds: (responseData?.data?.logs || []).map((l) => l._id),
            pagination: responseData?.data?.pagination,
            statusCode: responseData?.statusCode,
            message: responseData?.message,
        };
    }

    if (url.includes("/api/logs/archive/query")) {
        return {
            _omitted: true,
            description: "Archived logs query result omitted from RequestLog to prevent recursive bloat",
            logCount: responseData?.data?.logs?.length || 0,
            pagination: responseData?.data?.pagination,
            statusCode: responseData?.statusCode,
            message: responseData?.message,
        };
    }

    if (url.includes("/api/logs/decrypt-field")) {
        return {
            _omitted: true,
            description: "Decrypted payload omitted from RequestLog to prevent recursion",
            fieldsCount: responseData?.data?.fieldsCount || 0,
            fields: responseData?.data?.fields?.slice(0, 15),
            auditLogId: responseData?.data?.auditLogId,
            message: responseData?.message,
        };
    }

    if (url.includes("/api/logs/db-audit-logs") || url.includes("/api/logs/decryption-audits")) {
        return {
            _omitted: true,
            description: "Audit trail results omitted from RequestLog to prevent recursive bloat",
            count: responseData?.data?.audits?.length || 0,
            auditIds: (responseData?.data?.audits || []).map((a) => a._id),
            pagination: responseData?.data?.pagination,
            statusCode: responseData?.statusCode,
            message: responseData?.message,
        };
    }

    // Prefer structured file metadata for non-error file/static/stream/binary deliveries
    const explicitFileMeta = !isError ? (res?.locals?.__fileLogMeta || capturedFileMeta) : null;
    if (explicitFileMeta) {
        return buildFileResponseMetadata({
            ...explicitFileMeta,
            res,
            req,
        });
    }

    if (Buffer.isBuffer(responseData) || ArrayBuffer.isView(responseData)) {
        return buildFileResponseMetadata({
            body: responseData,
            res,
            req,
            deliveryMethod: "buffer",
        });
    }

    const contentType = String(res?.getHeader?.("content-type") || "");
    const contentDisposition = String(res?.getHeader?.("content-disposition") || "");
    const cleanUrl = String(url || "").split("?")[0];

    if (!isError && typeof responseData === "string") {
        const hasAttachment = /attachment|filename/i.test(contentDisposition);
        const isFileText =
            TEXT_DOCUMENT_CONTENT_TYPE_RE.test(contentType) ||
            (contentType.toLowerCase().includes("text/plain") && Boolean(path.extname(cleanUrl)));
        if (hasAttachment || isFileText) {
            return buildFileResponseMetadata({
                body: responseData,
                res,
                req,
                deliveryMethod: "file",
            });
        }
    }

    if (!isError && (responseData === null || responseData === undefined)) {
        const hasAttachment = /attachment|filename/i.test(contentDisposition);
        if (hasAttachment || FILE_STREAM_CONTENT_TYPE_RE.test(contentType)) {
            return buildFileResponseMetadata({
                res,
                req,
                deliveryMethod: "stream",
            });
        }
    }

    if (responseData && responseData._fileResponse === true) {
        return responseData;
    }

    return secureSanitize(responseData, { key: encryptionKey });
};

/**
 * Builds accurate, developer-useful error diagnostics & stack trace metadata
 * from thrown controller errors, stream errors, client aborts, or direct HTTP error responses.
 */
export const buildErrorDiagnostics = ({
    loggedError = null,
    streamErr = null,
    responseData = null,
    isAborted = false,
    isError = false,
    effectiveStatusCode = 200,
    res = null,
    req = null,
} = {}) => {
    if (!isError) {
        return { errorMessage: null, errorDetails: null };
    }

    const requestId = req?.requestId || null;
    const method = req?.method || null;
    const url = req?.originalUrl || req?.url || null;
    const route = req?.route?.path ? `${req.baseUrl || ""}${req.route.path}` : null;

    if (loggedError && typeof loggedError === "object") {
        const name = loggedError.name || "Error";
        const msg = loggedError.message || httpStatus[effectiveStatusCode] || "Error occurred";
        const summary = msg.startsWith(`${name}:`) ? msg : `${name}: ${msg}`;
        return {
            errorMessage: summary,
            errorDetails: {
                source: "errorHandler",
                ...loggedError,
                statusCode: loggedError.statusCode || effectiveStatusCode,
                requestId: loggedError.requestId || requestId,
                method: loggedError.method || method,
                url: loggedError.url || url,
                route: loggedError.route || route,
            },
        };
    }

    if (streamErr) {
        const name = streamErr.name || "StreamError";
        const msg = streamErr.message || "Response stream error";
        return {
            errorMessage: `${name}: ${msg}`,
            errorDetails: {
                source: "stream",
                name,
                message: msg,
                code: streamErr.code || null,
                statusCode: effectiveStatusCode,
                headersSent: Boolean(res?.headersSent),
                requestId,
                method,
                url,
                route,
                stack: streamErr.stack || null,
            },
        };
    }

    if (isAborted && !res?.headersSent) {
        const msg = "Client closed connection before response headers were sent";
        return {
            errorMessage: `ClientAbortError: ${msg}`,
            errorDetails: {
                source: "clientAbort",
                name: "ClientAbortError",
                message: msg,
                code: "ECONNABORTED",
                statusCode: effectiveStatusCode,
                headersSent: false,
                requestId,
                method,
                url,
                route,
            },
        };
    }

    const bodyMessage =
        (typeof responseData === "object" && responseData !== null
            ? responseData.message || responseData.error || responseData.detail
            : typeof responseData === "string" && responseData.trim()
              ? responseData.trim().slice(0, 300)
              : null) ||
        httpStatus[effectiveStatusCode] ||
        `HTTP ${effectiveStatusCode} Error`;

    const responseCode =
        typeof responseData === "object" && responseData !== null ? responseData.code || null : null;

    return {
        errorMessage: `${effectiveStatusCode} ${httpStatus[effectiveStatusCode] || "Error"}: ${bodyMessage}`,
        errorDetails: {
            source: "httpResponse",
            name: `Http${effectiveStatusCode}Error`,
            message: bodyMessage,
            code: responseCode,
            statusCode: effectiveStatusCode,
            headersSent: Boolean(res?.headersSent),
            requestId,
            method,
            url,
            route,
        },
    };
};

const requestLoggerMiddleware = async (req, res, next) => {
    // Ignore internal socket.io polling packets to prevent feedback loops
    if (req.originalUrl && req.originalUrl.startsWith("/socket.io")) {
        return next();
    }

    const start = Date.now();
    const reqId = crypto.randomUUID();
    req.requestId = reqId;

    let userId = null;

    try {
        const token =
            req.headers.authorization?.split(" ")[1] ||
            req.cookies?.accessToken ||
            req.cookies?.token;
        if (token) {
            const decodedToken = jwt.verify(token, config.jwt.secret);
            userId = decodedToken?.id || null;
        }
    } catch (error) {
        // Token verification fail silently for request logging
    }

    req.ipDetails = getIpDetails(req);
    const clientIp = req.ipDetails?.clientIp || req.ip || "Unknown";
    const resolvedOrigin = resolveRequestOrigin(req, { fallback: "Unknown" });
    const rawUserAgent = req.headers["user-agent"] || "Unknown";
    const browserInfo = parseClientBrowserInfo(req);
    const compactClientInfo = {
        browser: browserInfo.browser,
        browserVersion: browserInfo.browserVersion,
        os: browserInfo.os,
        osVersion: browserInfo.osVersion,
        device: browserInfo.device,
        isBrowser: browserInfo.isBrowser,
    };

    const initialSuspiciousReason = classifySecurityThreat(req.originalUrl || req.url);

    // Broadcast request start to real-time admin monitoring
    recordRequestStart({
        id: reqId,
        method: req.method,
        url: req.originalUrl,
        ip: clientIp,
        origin: resolvedOrigin,
        userAgent: rawUserAgent,
        browser: browserInfo.label,
        clientInfo: compactClientInfo,
        isSuspicious: Boolean(initialSuspiciousReason),
        suspiciousReason: initialSuspiciousReason,
        suspiciousLabel: initialSuspiciousReason ? getSuspiciousReasonLabel(initialSuspiciousReason) : null,
        startTime: start,
        userId,
    });

    // Intercept and capture response data & file deliveries
    const originalSend = res.send;
    const originalSendFile = res.sendFile;
    const originalDownload = res.download;
    let responseData = null;
    let capturedFileMeta = null;

    res.sendFile = function (filePath, options) {
        if (!capturedFileMeta || capturedFileMeta.deliveryMethod !== "download") {
            const rootDir = options && typeof options === "object" ? options.root : null;
            const resolvedPath =
                typeof filePath === "string"
                    ? rootDir
                        ? path.resolve(rootDir, filePath)
                        : path.resolve(filePath)
                    : null;
            capturedFileMeta = {
                filePath: resolvedPath,
                deliveryMethod: "sendFile",
            };
        }
        return originalSendFile.apply(this, arguments);
    };

    res.download = function (filePath, filename) {
        const resolvedPath = typeof filePath === "string" ? path.resolve(filePath) : null;
        capturedFileMeta = {
            filePath: resolvedPath,
            downloadName: typeof filename === "string" ? filename : undefined,
            deliveryMethod: "download",
        };
        return originalDownload.apply(this, arguments);
    };

    res.send = function (body) {
        if (Buffer.isBuffer(body) || ArrayBuffer.isView(body)) {
            responseData = body;
        } else if (typeof body === "string") {
            try {
                responseData = JSON.parse(body);
            } catch (error) {
                responseData = body;
            }
        } else {
            responseData = body;
        }
        return originalSend.apply(this, arguments);
    };

    // Capture completion reliably on finish, premature socket close, error, or client abort
    let finishHandled = false;
    onFinished(res, async (err) => {
        if (finishHandled) return;
        finishHandled = true;

        const durationMs = Date.now() - start;
        const statusCode = res.statusCode || (err ? 500 : 200);
        // Identify premature connection drop or uncompleted response
        const isAborted = Boolean(err) || !res.writableEnded;
        // Keep sent <400 status if client dropped socket after headers flushed (e.g. health probes / HEAD checks)
        const isPostHeaderClientDisconnect =
            res.headersSent &&
            statusCode < 400 &&
            isAborted &&
            (!err ||
                ["ECONNRESET", "EPIPE", "ERR_STREAM_PREMATURE_CLOSE"].includes(err.code) ||
                /aborted|premature|ECONNRESET|EPIPE/i.test(err.message || ""));
        const effectiveStatusCode =
            !res.headersSent && isAborted && statusCode < 400 ? 499 : statusCode;
        const isError =
            effectiveStatusCode >= 400 || (isAborted && !isPostHeaderClientDisconnect);

        const { errorMessage, errorDetails } = buildErrorDiagnostics({
            loggedError: res.locals?.__loggedError || null,
            streamErr: err || null,
            responseData,
            isAborted,
            isError,
            effectiveStatusCode,
            res,
            req,
        });

        const fallbackThreatReason = classifySecurityThreat(req.originalUrl || req.url);
        const suspiciousActivity = req.suspiciousActivity || null;
        const isSuspicious = Boolean(suspiciousActivity?.isSuspicious || fallbackThreatReason);
        const suspiciousReason = suspiciousActivity?.reason || fallbackThreatReason || null;
        const suspiciousLabel = isSuspicious ? getSuspiciousReasonLabel(suspiciousReason) : null;
        const suspiciousDetails = isSuspicious
            ? {
                  reason: suspiciousReason,
                  label: suspiciousLabel,
                  category:
                      suspiciousActivity?.category ||
                      (suspiciousReason === "env_honeypot_probe" ? "env_honeypot" : "security_shield"),
                  rateLimited: Boolean(suspiciousActivity?.rateLimited || effectiveStatusCode === 429),
                  ...(Number.isFinite(suspiciousActivity?.strikeCount)
                      ? { strikeCount: suspiciousActivity.strikeCount }
                      : {}),
              }
            : null;

        // Broadcast finish event to real-time admin monitoring (always decrements in-flight counter)
        recordRequestFinish({
            id: reqId,
            method: req.method,
            url: req.originalUrl,
            path: req.originalUrl,
            ip: clientIp,
            origin: resolvedOrigin,
            userAgent: rawUserAgent,
            browser: browserInfo.label,
            clientInfo: compactClientInfo,
            statusCode: effectiveStatusCode,
            durationMs,
            responseTime: durationMs,
            isError,
            errorMessage,
            errorDetails,
            isSuspicious,
            suspiciousReason,
            suspiciousLabel,
            suspiciousDetails,
            finishTime: Date.now(),
            timestamp: Date.now(),
            userId,
        });

        // Skip persisting client disconnects/aborts or repeatedly jailed scanner floods
        if ((isAborted && (!err || isPostHeaderClientDisconnect)) || req.skipDbRequestLog) {
            return;
        }

        // Storage Optimization Guard: Skip persisting successful high-frequency uptime checks and polling routes
        // Suspicious probes and errors (>= 400) are ALWAYS stored unless throttled by skipDbRequestLog.
        if (!isError && !isSuspicious) {
            const cleanUrl = (req.originalUrl || "").split("?")[0];
            const isNoisyUptimeOrPoll =
                cleanUrl === "/" ||
                cleanUrl === "/health" ||
                cleanUrl === "/ping" ||
                cleanUrl === "/favicon.ico" ||
                cleanUrl === "/robots.txt" ||
                cleanUrl === "/api/notifications/unread-count";

            if (isNoisyUptimeOrPoll) {
                return;
            }
        }

        // Avoid queuing buffered writes into Mongoose if the database connection is not active
        if (RequestLog.db?.readyState !== 1) {
            return;
        }

        // Persist into MongoDB RequestLog collection with confidential fields securely encrypted
        try {
            const encryptionKey = config.logEncryptionKey;
            const sanitizedHeaders = secureSanitize(req.headers, { key: encryptionKey });
            const sanitizedBody = secureSanitize(req.body, { key: encryptionKey });

            const url = req.originalUrl || "";
            const sanitizedResponse = resolveLogResponseBody({
                url,
                responseData,
                capturedFileMeta,
                res,
                req,
                isError,
                encryptionKey,
            });

            // Universal Size Guard: Ensure no single log's responseBody or requestBody exceeds 50 KB
            const MAX_LOG_PAYLOAD_SIZE = 50 * 1024; // 50 KB

            let finalResponseBody = sanitizedResponse;
            try {
                const resStr = JSON.stringify(sanitizedResponse);
                if (resStr && resStr.length > MAX_LOG_PAYLOAD_SIZE) {
                    finalResponseBody = {
                        _truncated: true,
                        description: `Response body truncated (${(resStr.length / 1024).toFixed(1)} KB exceeds 50 KB limit)`,
                        statusCode: responseData?.statusCode,
                        message: responseData?.message,
                    };
                }
            } catch (e) {
                finalResponseBody = "[Unserializable Response]";
            }

            let finalRequestBody = sanitizedBody;
            try {
                const reqStr = JSON.stringify(sanitizedBody);
                if (reqStr && reqStr.length > MAX_LOG_PAYLOAD_SIZE) {
                    finalRequestBody = {
                        _truncated: true,
                        description: `Request body truncated (${(reqStr.length / 1024).toFixed(1)} KB exceeds 50 KB limit)`,
                    };
                }
            } catch (e) {
                finalRequestBody = "[Unserializable Request Body]";
            }

            const sanitizedErrorDetails = errorDetails
                ? secureSanitize(errorDetails, { key: encryptionKey })
                : null;

            const logEntry = new RequestLog({
                requestType: req.headers["content-type"] || "Unknown",
                requestStatus: isError ? "Failed" : "Successful",
                errors: errorMessage,
                errorDetails: sanitizedErrorDetails,
                durationMs,
                ipAddress: req.ipDetails,
                origin: resolvedOrigin,
                userAgent: rawUserAgent,
                browser: browserInfo.label,
                clientInfo: compactClientInfo,
                requestMethod: req.method,
                requestUrl: req.originalUrl,
                requestHeaders: sanitizedHeaders,
                requestBody: finalRequestBody,
                responseStatus: effectiveStatusCode,
                responseBody: finalResponseBody,
                isSuspicious,
                suspiciousReason,
                suspiciousDetails,
                user: userId,
                createdAt: new Date(),
            });

            await logEntry.save();
        } catch (error) {
            console.error("Error saving request log to MongoDB:", error);
        }
    });

    next();
};

export default requestLoggerMiddleware;
