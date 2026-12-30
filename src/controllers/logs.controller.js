import fs from "fs";
import path from "path";
import os from "os";
import mongoose from "mongoose";
import asyncHandler from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";
import httpStatus from "http-status";
import models from "../models/index.js";
import { getLiveMetrics } from "../sockets/socket.js";
import ApiResponse from "../utils/ApiResponse.js";
import diffUtil from "../utils/diff.util.js";
import { decryptText, findEncryptedFieldPaths } from "../utils/crypto.util.js";
import config from "../config/env.config.js";
import services from "../services/index.js";
import getIpDetails from "../utils/getIpDetails.js";
import { resolveRequestOrigin } from "../utils/requestContext.util.js";
import {
    buildSuspiciousRequestQuery,
    annotateSuspiciousLogRecord,
} from "../middlewares/securityShield.middleware.js";

const logsDirectory = path.join(process.cwd(), "logs");
const safeLogFileNamePattern = /^logs-\d{4}-\d{2}-\d{2}\.html$/;

const escapeRegExp = (str) => String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Builds an exact-match MongoDB filter for a client IP across primary, proxy,
 * and IPv4-mapped IPv6 fields without partial prefix collisions (e.g. 10.0.0.1 vs 10.0.0.10).
 */
export const buildIpFilterCondition = (rawIp) => {
    const cleanIp = String(rawIp || "").trim();
    if (!cleanIp) return null;

    const bareIp = cleanIp.startsWith("::ffff:") ? cleanIp.slice(7) : cleanIp;
    const variants = Array.from(new Set([cleanIp, bareIp, `::ffff:${bareIp}`].filter(Boolean)));
    const escapedBare = escapeRegExp(bareIp);
    const boundaryRegex = { $regex: `(?:^|[\\s,])${escapedBare}(?:$|[\\s,])`, $options: "i" };

    return {
        $or: [
            { "ipAddress.clientIp": { $in: variants } },
            { "ipAddress.reqIP": { $in: variants } },
            { "ipAddress.xRealIp": { $in: variants } },
            { "ipAddress.cfConnectingIp": { $in: variants } },
            { "ipAddress.xForwardedFor": boundaryRegex },
        ],
    };
};

const setRawLogSecurityHeaders = (res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
};

const getLogFilePath = (date) => path.join(logsDirectory, `logs-${date}.html`);

const getValidatedFilePath = (fileName) => {
    if (!safeLogFileNamePattern.test(fileName)) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Invalid log file name format");
    }
    return path.join(logsDirectory, fileName);
};

export const getAllLogs = asyncHandler(async (req, res) => {
    if (!fs.existsSync(logsDirectory)) {
        return res.status(200).json({
            logs: [],
            pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const search = (req.query.search || "").trim().toLowerCase();
    const sortBy = req.query.sortBy || "date"; // "date" | "size" | "updatedAt"
    const order = req.query.order === "asc" ? "asc" : "desc";

    let files = fs
        .readdirSync(logsDirectory)
        .filter((file) => safeLogFileNamePattern.test(file))
        .map((file) => {
            const filePath = path.join(logsDirectory, file);
            const stats = fs.statSync(filePath);
            return {
                fileName: file,
                size: stats.size,
                updatedAt: stats.mtime.toISOString(),
            };
        });

    if (search) {
        files = files.filter((f) => f.fileName.toLowerCase().includes(search));
    }

    files.sort((a, b) => {
        let comp = 0;
        if (sortBy === "size") {
            comp = a.size - b.size;
        } else if (sortBy === "updatedAt") {
            comp = new Date(a.updatedAt) - new Date(b.updatedAt);
        } else {
            comp = a.fileName.localeCompare(b.fileName);
        }
        return order === "asc" ? comp : -comp;
    });

    const total = files.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const skip = (page - 1) * limit;
    const paginatedLogs = files.slice(skip, skip + limit);

    res.status(200).json({
        logs: paginatedLogs,
        pagination: {
            page,
            limit,
            total,
            totalPages,
        },
        filters: {
            search: req.query.search || "",
            sortBy,
            order,
        },
    });
});

export const getLogByFileName = asyncHandler(async (req, res) => {
    const { fileName } = req.params;
    const filePath = getValidatedFilePath(fileName);

    if (!fs.existsSync(filePath)) {
        throw new ApiError(httpStatus.NOT_FOUND, "Log file not found");
    }

    const content = fs.readFileSync(filePath, "utf-8");
    setRawLogSecurityHeaders(res);
    res.status(200).send(content);
});

export const getLogsByDate = asyncHandler(async (req, res) => {
    const { date } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Date format must be YYYY-MM-DD");
    }

    const filePath = getLogFilePath(date);
    if (!fs.existsSync(filePath)) {
        throw new ApiError(httpStatus.NOT_FOUND, `Log file for date ${date} not found`);
    }

    const content = fs.readFileSync(filePath, "utf-8");
    setRawLogSecurityHeaders(res);
    res.status(200).send(content);
});

export const getRecentLogs = asyncHandler(async (req, res) => {
    const date = new Date().toISOString().split("T")[0];
    const filePath = getLogFilePath(date);

    if (!fs.existsSync(filePath)) {
        throw new ApiError(httpStatus.NOT_FOUND, "Recent log file not found for today");
    }

    const content = fs.readFileSync(filePath, "utf-8");
    setRawLogSecurityHeaders(res);
    res.status(200).send(content);
});

export const getSystemStats = asyncHandler(async (req, res) => {
    const liveMetrics = getLiveMetrics();
    const memoryUsage = process.memoryUsage();

    // Query MongoDB counters
    const [totalUsers, totalRequestLogs, totalDbLogs] = await Promise.all([
        models.User.countDocuments({ deleted: { $ne: true } }).catch(() => 0),
        models.RequestLog.countDocuments().catch(() => 0),
        models.DbLogs.countDocuments().catch(() => 0),
    ]);

    const mongoStatus = ["disconnected", "connected", "connecting", "disconnecting"][
        mongoose.connection.readyState
    ] || "unknown";

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;

    const stats = {
        host: {
            hostname: os.hostname(),
            platform: os.platform(),
            arch: os.arch(),
            cpuModel: os.cpus()[0]?.model || "CPU",
            cpuCores: os.cpus().length,
            loadAvg: os.loadavg().map((l) => l.toFixed(2)),
            totalMemoryGb: (totalMem / 1024 / 1024 / 1024).toFixed(2),
            usedMemoryGb: (usedMem / 1024 / 1024 / 1024).toFixed(2),
            freeMemoryGb: (freeMem / 1024 / 1024 / 1024).toFixed(2),
            totalMemoryMb: Math.round(totalMem / 1024 / 1024),
            usedMemoryMb: Math.round(usedMem / 1024 / 1024),
            freeMemoryMb: Math.round(freeMem / 1024 / 1024),
            memoryPercentUsed: ((usedMem / totalMem) * 100).toFixed(1),
            memoryPercentFree: ((freeMem / totalMem) * 100).toFixed(1),
            uptimeSeconds: Math.floor(os.uptime()),
        },
        nodeProcess: {
            pid: process.pid,
            version: process.version,
            uptimeSeconds: Math.floor(process.uptime()),
            rssMb: (memoryUsage.rss / 1024 / 1024).toFixed(1),
            heapTotalMb: (memoryUsage.heapTotal / 1024 / 1024).toFixed(1),
            heapUsedMb: (memoryUsage.heapUsed / 1024 / 1024).toFixed(1),
            externalMb: (memoryUsage.external / 1024 / 1024).toFixed(1),
            percentOfHostRam: ((memoryUsage.rss / totalMem) * 100).toFixed(2),
            heapPercentUsed: ((memoryUsage.heapUsed / memoryUsage.heapTotal) * 100).toFixed(1),
        },
        server: {
            uptime: Math.floor(process.uptime()),
            pid: process.pid,
            nodeVersion: process.version,
            platform: os.platform(),
            arch: os.arch(),
            cpuCount: os.cpus().length,
            memory: {
                totalMb: (totalMem / 1024 / 1024).toFixed(0),
                freeMb: (freeMem / 1024 / 1024).toFixed(0),
                usedMb: (usedMem / 1024 / 1024).toFixed(0),
                heapUsedMb: (memoryUsage.heapUsed / 1024 / 1024).toFixed(1),
                heapTotalMb: (memoryUsage.heapTotal / 1024 / 1024).toFixed(1),
                rssMb: (memoryUsage.rss / 1024 / 1024).toFixed(1),
            },
        },
        database: {
            status: mongoStatus,
            host: mongoose.connection.host || "localhost",
            name: mongoose.connection.name || "mongodb",
            totalUsers,
            totalRequestLogs,
            totalDbLogs,
        },
        liveMetrics,
    };

    res.status(200).json(new ApiResponse(200, stats, "System metrics fetched successfully"));
});

export const getDbRequestLogs = asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const filter = {};
    const baseAndConditions = [];

    if (req.query.status) {
        filter.requestStatus = req.query.status;
    }
    if (req.query.method) {
        filter.requestMethod = req.query.method.toUpperCase();
    }
    if (req.query.statusCode) {
        filter.responseStatus = parseInt(req.query.statusCode, 10);
    } else if (req.query.statusGroup) {
        const groupRanges = {
            "2xx": { $gte: 200, $lt: 300 },
            "3xx": { $gte: 300, $lt: 400 },
            "4xx": { $gte: 400, $lt: 500 },
            "5xx": { $gte: 500, $lt: 600 },
        };
        const range = groupRanges[String(req.query.statusGroup).toLowerCase()];
        if (range) {
            filter.responseStatus = range;
        }
    }
    if (req.query.ip) {
        const ipCondition = buildIpFilterCondition(req.query.ip);
        if (ipCondition) {
            baseAndConditions.push(ipCondition);
        }
    }
    if (req.query.search) {
        const searchRegex = { $regex: escapeRegExp(req.query.search.trim()), $options: "i" };
        baseAndConditions.push({
            $or: [
                { requestUrl: searchRegex },
                { origin: searchRegex },
                { browser: searchRegex },
                { userAgent: searchRegex },
                { suspiciousReason: searchRegex },
                { "clientInfo.browser": searchRegex },
                { "clientInfo.os": searchRegex },
                { "requestHeaders.user-agent": searchRegex },
                { "ipAddress.clientIp": searchRegex },
                { errors: searchRegex },
                { "errorDetails.name": searchRegex },
                { "errorDetails.message": searchRegex },
                { "errorDetails.stack": searchRegex },
            ],
        });
    }
    if (req.query.dateFrom || req.query.dateTo) {
        filter.createdAt = {};
        if (req.query.dateFrom) {
            filter.createdAt.$gte = new Date(req.query.dateFrom);
        }
        if (req.query.dateTo) {
            const end = new Date(req.query.dateTo);
            end.setHours(23, 59, 59, 999);
            filter.createdAt.$lte = end;
        }
    }

    const suspiciousFilter = String(req.query.suspicious || "").trim().toLowerCase();
    const suspiciousReason = String(req.query.suspiciousReason || "").trim();

    const buildMergedFilter = (conditions) => {
        const merged = { ...filter };
        if (conditions.length === 1) {
            Object.assign(merged, conditions[0]);
        } else if (conditions.length > 1) {
            merged.$and = conditions;
        }
        return merged;
    };

    const baseFilter = buildMergedFilter(baseAndConditions);
    const suspiciousCountFilter =
        Object.keys(baseFilter).length > 0
            ? { $and: [baseFilter, buildSuspiciousRequestQuery()] }
            : buildSuspiciousRequestQuery();

    const finalAndConditions = [...baseAndConditions];
    if (["true", "1", "only", "yes"].includes(suspiciousFilter)) {
        finalAndConditions.push(buildSuspiciousRequestQuery(suspiciousReason));
    } else if (suspiciousReason) {
        finalAndConditions.push(buildSuspiciousRequestQuery(suspiciousReason));
    } else if (["false", "0", "clean", "no"].includes(suspiciousFilter)) {
        finalAndConditions.push({ $nor: [buildSuspiciousRequestQuery()] });
    }

    const finalFilter = buildMergedFilter(finalAndConditions);

    const allowedSortFields = [
        "createdAt",
        "responseStatus",
        "durationMs",
        "requestMethod",
        "requestUrl",
        "requestType",
        "origin",
        "browser",
        "isSuspicious",
    ];
    const sortBy = allowedSortFields.includes(req.query.sortBy) ? req.query.sortBy : "createdAt";
    const order = req.query.order === "asc" ? 1 : -1;
    const sort = { [sortBy]: order };

    const [total, suspiciousCount, rawLogs] = await Promise.all([
        models.RequestLog.countDocuments(finalFilter),
        models.RequestLog.countDocuments(suspiciousCountFilter),
        models.RequestLog.find(finalFilter)
            .sort(sort)
            .skip(skip)
            .limit(limit)
            .populate("user", "email fullName role")
            .allowDiskUse(true)
            .lean(),
    ]);

    const logs = rawLogs.map((entry) => annotateSuspiciousLogRecord(entry));

    res.status(200).json(
        new ApiResponse(
            200,
            {
                logs,
                suspiciousCount,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit) || 1,
                },
                filters: {
                    search: req.query.search || "",
                    ip: req.query.ip || "",
                    status: req.query.status || "",
                    method: req.query.method || "",
                    statusCode: req.query.statusCode || "",
                    statusGroup: req.query.statusGroup || "",
                    suspicious: suspiciousFilter,
                    suspiciousReason,
                    sortBy,
                    order: req.query.order === "asc" ? "asc" : "desc",
                },
            },
            "Request logs retrieved successfully"
        )
    );
});

export const getDbAuditLogs = asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const filter = {};
    if (req.query.collection) {
        filter.affectedCollection = req.query.collection;
    }
    if (req.query.transactionType) {
        filter.transactionType = req.query.transactionType;
    }
    if (req.query.status) {
        filter.status = req.query.status;
    }
    if (req.query.search) {
        const searchRegex = { $regex: escapeRegExp(req.query.search.trim()), $options: "i" };
        filter.$or = [
            { affectedCollection: searchRegex },
            { transactionDetails: searchRegex },
            { origin: searchRegex },
        ];
    }
    if (req.query.dateFrom || req.query.dateTo) {
        filter.createdAt = {};
        if (req.query.dateFrom) {
            filter.createdAt.$gte = new Date(req.query.dateFrom);
        }
        if (req.query.dateTo) {
            const end = new Date(req.query.dateTo);
            end.setHours(23, 59, 59, 999);
            filter.createdAt.$lte = end;
        }
    }

    const allowedSortFields = ["createdAt", "transactionType", "affectedCollection", "status"];
    const sortBy = allowedSortFields.includes(req.query.sortBy) ? req.query.sortBy : "createdAt";
    const order = req.query.order === "asc" ? 1 : -1;
    const sort = { [sortBy]: order };

    const [total, logs, distinctCollections] = await Promise.all([
        models.DbLogs.countDocuments(filter),
        models.DbLogs.find(filter)
            .sort(sort)
            .skip(skip)
            .limit(limit)
            .populate("user", "email fullName role")
            .lean(),
        models.DbLogs.distinct("affectedCollection").catch(() => []),
    ]);

    res.status(200).json(
        new ApiResponse(
            200,
            {
                logs,
                availableCollections: distinctCollections || [],
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit) || 1,
                },
                filters: {
                    search: req.query.search || "",
                    collection: req.query.collection || "",
                    transactionType: req.query.transactionType || "",
                    status: req.query.status || "",
                    sortBy,
                    order: req.query.order === "asc" ? "asc" : "desc",
                },
            },
            "DB audit logs retrieved successfully"
        )
    );
});

/**
 * Get registered Mongoose models available for versioning exploration.
 */
export const getAvailableModels = asyncHandler(async (req, res) => {
    const registered = Object.keys(mongoose.models).filter((name) => {
        return name !== "DbLogs" && name !== "RequestLog";
    });

    res.status(200).json(
        new ApiResponse(200, { models: registered }, "Available models retrieved successfully")
    );
});

/**
 * Get paginated document list for a specific model, including both active and deleted documents.
 */
export const getModelDocuments = asyncHandler(async (req, res) => {
    const { modelName } = req.params;
    const Model = mongoose.models[modelName];
    if (!Model) {
        throw new ApiError(httpStatus.BAD_REQUEST, `Model '${modelName}' not found`);
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;
    const search = (req.query.search || "").trim();
    const status = req.query.status || "all"; // all, active, deleted

    const escapedSearch = escapeRegExp(search);

    // 1. Fetch active filter & count at DB level (bounded)
    const activeFilter = {};
    if (search) {
        const searchRegex = { $regex: escapedSearch, $options: "i" };
        const stringPaths = Object.keys(Model.schema.paths).filter((p) => {
            const type = Model.schema.paths[p].instance;
            return type === "String" && !p.startsWith("_") && p !== "password";
        });
        if (stringPaths.length > 0) {
            activeFilter.$or = stringPaths.map((p) => ({ [p]: searchRegex }));
        }
        if (mongoose.Types.ObjectId.isValid(search)) {
            activeFilter.$or = (activeFilter.$or || []).concat({ _id: new mongoose.Types.ObjectId(search) });
        }
    }

    const fetchLatestCommitMap = async (docIds) => {
        if (!docIds || docIds.length === 0) return new Map();
        const latestCommits = await models.DbLogs.aggregate([
            {
                $match: {
                    affectedCollection: modelName,
                    affectedDocumentId: { $in: docIds },
                },
            },
            { $sort: { version: -1 } },
            {
                $group: {
                    _id: "$affectedDocumentId",
                    version: { $first: "$version" },
                    summary: { $first: "$summary" },
                    createdAt: { $first: "$createdAt" },
                },
            },
        ]);
        return new Map(latestCommits.map((c) => [c._id.toString(), c]));
    };

    const formatTitle = (doc, fallbackId) => {
        const title =
            doc?.email ||
            doc?.userName ||
            doc?.fullName?.firstName ||
            doc?.displayName ||
            doc?.title ||
            fallbackId;
        return typeof title === "object" ? JSON.stringify(title) : String(title);
    };

    const formatActiveDocs = async (docs) => {
        const commitMap = await fetchLatestCommitMap(docs.map((d) => d._id));
        return docs.map((doc) => {
            const latestCommit = commitMap.get(doc._id.toString());
            return {
                _id: doc._id,
                displayTitle: formatTitle(doc, doc._id.toString()),
                status: "active",
                currentVersion: latestCommit?.version || 1,
                updatedAt: doc.updatedAt || doc.createdAt,
                summary: latestCommit?.summary || "Active document",
                rawDoc: doc,
            };
        });
    };

    let activeCount = 0;
    let deletedCount = 0;
    let paginatedDocs = [];

    if (status === "active") {
        activeCount = await Model.countDocuments(activeFilter);
        const activeDocs = await Model.find(activeFilter)
            .sort({ updatedAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean();
        paginatedDocs = await formatActiveDocs(activeDocs);
    } else {
        const deletedWindow = status === "deleted" ? limit : skip + limit;
        const deletedSkip = status === "deleted" ? skip : 0;
        const collectionName = Model.collection.collectionName;

        const deletePipeline = [
            {
                $match: {
                    affectedCollection: modelName,
                    transactionType: "delete",
                },
            },
            { $sort: { createdAt: -1 } },
            {
                $group: {
                    _id: "$affectedDocumentId",
                    version: { $first: "$version" },
                    updatedAt: { $first: "$createdAt" },
                    summary: { $first: "$summary" },
                    snapshot: { $first: "$diff.snapshot" },
                },
            },
            {
                $lookup: {
                    from: collectionName,
                    localField: "_id",
                    foreignField: "_id",
                    pipeline: [{ $project: { _id: 1 } }],
                    as: "activeMatch",
                },
            },
            { $match: { activeMatch: { $eq: [] } } },
        ];

        if (search) {
            const searchRegex = { $regex: escapedSearch, $options: "i" };
            const orConds = [
                { "snapshot.email": searchRegex },
                { "snapshot.userName": searchRegex },
                { "snapshot.fullName.firstName": searchRegex },
                { "snapshot.displayName": searchRegex },
                { "snapshot.title": searchRegex },
            ];
            if (mongoose.Types.ObjectId.isValid(search)) {
                orConds.push({ _id: new mongoose.Types.ObjectId(search) });
            }
            deletePipeline.push({ $match: { $or: orConds } });
        }

        deletePipeline.push(
            { $sort: { updatedAt: -1 } },
            {
                $facet: {
                    total: [{ $count: "count" }],
                    docs: [
                        { $skip: deletedSkip },
                        { $limit: deletedWindow },
                        { $project: { activeMatch: 0 } },
                    ],
                },
            }
        );

        const [aggResult] = await models.DbLogs.aggregate(deletePipeline);
        deletedCount = aggResult?.total?.[0]?.count || 0;
        const formattedDeleted = (aggResult?.docs || []).map((commit) => ({
            _id: commit._id,
            displayTitle: formatTitle(commit.snapshot, commit._id.toString()),
            status: "deleted",
            currentVersion: commit.version,
            updatedAt: commit.updatedAt,
            summary: commit.summary || "Deleted document",
            rawDoc: commit.snapshot || {},
        }));

        if (status === "deleted") {
            paginatedDocs = formattedDeleted;
        } else {
            activeCount = await Model.countDocuments(activeFilter);
            const activeWindow = await Model.find(activeFilter)
                .sort({ updatedAt: -1 })
                .limit(skip + limit)
                .select({ updatedAt: 1, createdAt: 1 })
                .lean();

            const mergedHeaders = [
                ...activeWindow.map((doc) => ({
                    kind: "active",
                    _id: doc._id,
                    sortDate: new Date(doc.updatedAt || doc.createdAt || 0).getTime(),
                })),
                ...formattedDeleted.map((doc) => ({
                    kind: "deleted",
                    doc,
                    sortDate: new Date(doc.updatedAt || 0).getTime(),
                })),
            ];
            mergedHeaders.sort((a, b) => b.sortDate - a.sortDate);

            const pageSlice = mergedHeaders.slice(skip, skip + limit);
            const neededActiveIds = pageSlice.filter((item) => item.kind === "active").map((item) => item._id);

            const hydratedActiveMap = new Map();
            if (neededActiveIds.length > 0) {
                const fullActiveDocs = await Model.find({ _id: { $in: neededActiveIds } }).lean();
                const formatted = await formatActiveDocs(fullActiveDocs);
                formatted.forEach((doc) => hydratedActiveMap.set(doc._id.toString(), doc));
            }

            paginatedDocs = pageSlice
                .map((item) => (item.kind === "active" ? hydratedActiveMap.get(item._id.toString()) : item.doc))
                .filter(Boolean);
        }
    }

    const total = status === "active" ? activeCount : status === "deleted" ? deletedCount : activeCount + deletedCount;

    res.status(200).json(
        new ApiResponse(
            200,
            {
                modelName,
                documents: paginatedDocs,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit) || 1,
                },
                counts: {
                    total,
                    active: activeCount,
                    deleted: deletedCount,
                },
            },
            `Documents for model ${modelName} fetched successfully`
        )
    );
});

/**
 * Get all commits/revisions for a specific document.
 */
export const getDocumentHistory = asyncHandler(async (req, res) => {
    const { modelName, documentId } = req.params;
    const Model = mongoose.models[modelName];
    if (!Model) {
        throw new ApiError(httpStatus.BAD_REQUEST, `Model '${modelName}' not found`);
    }

    const commits = await models.DbLogs.find({
        affectedCollection: modelName,
        affectedDocumentId: documentId,
    })
        .sort({ version: 1 })
        .populate("user", "email fullName role")
        .lean();

    const activeDoc = await Model.findById(documentId).lean();
    const currentStatus = activeDoc ? "active" : "deleted";

    res.status(200).json(
        new ApiResponse(
            200,
            {
                documentId,
                modelName,
                currentStatus,
                latestVersion: commits[commits.length - 1]?.version || 0,
                totalCommits: commits.length,
                commits,
            },
            "Document history retrieved successfully"
        )
    );
});

/**
 * Reconstruct document at any given version.
 */
export const getDocumentVersion = asyncHandler(async (req, res) => {
    const { modelName, documentId, version } = req.params;
    const Model = mongoose.models[modelName];
    if (!Model) {
        throw new ApiError(httpStatus.BAD_REQUEST, `Model '${modelName}' not found`);
    }

    const targetVersion = parseInt(version, 10);
    const commits = await models.DbLogs.find({
        affectedCollection: modelName,
        affectedDocumentId: documentId,
    })
        .sort({ version: 1 })
        .populate("user", "email fullName role")
        .lean();

    if (!commits || commits.length === 0) {
        throw new ApiError(httpStatus.NOT_FOUND, "No commit history found for this document");
    }

    const reconstruction = diffUtil.reconstructDocumentAtVersion(commits, targetVersion);

    res.status(200).json(
        new ApiResponse(
            200,
            {
                documentId,
                modelName,
                requestedVersion: targetVersion,
                reconstructedVersion: reconstruction.currentVersion,
                isDeleted: reconstruction.isDeleted,
                state: reconstruction.state,
                lastCommit: reconstruction.lastCommit,
            },
            `Document reconstructed at version ${targetVersion}`
        )
    );
});

/**
 * Compare two versions of a document to produce a Git-like diff tree.
 */
export const compareDocumentVersions = asyncHandler(async (req, res) => {
    const { modelName, documentId } = req.params;
    const Model = mongoose.models[modelName];
    if (!Model) {
        throw new ApiError(httpStatus.BAD_REQUEST, `Model '${modelName}' not found`);
    }

    const v1 = parseInt(req.query.v1, 10);
    const v2 = parseInt(req.query.v2, 10);

    if (isNaN(v1) || isNaN(v2)) {
        throw new ApiError(httpStatus.BAD_REQUEST, "v1 and v2 query parameters must be integers");
    }

    const commits = await models.DbLogs.find({
        affectedCollection: modelName,
        affectedDocumentId: documentId,
    })
        .sort({ version: 1 })
        .lean();

    if (!commits || commits.length === 0) {
        throw new ApiError(httpStatus.NOT_FOUND, "No history found for document");
    }

    const recon1 = diffUtil.reconstructDocumentAtVersion(commits, v1);
    const recon2 = diffUtil.reconstructDocumentAtVersion(commits, v2);

    const diff = diffUtil.calculateObjectDiff(recon1.state, recon2.state);

    res.status(200).json(
        new ApiResponse(
            200,
            {
                documentId,
                modelName,
                v1: { version: v1, state: recon1.state, isDeleted: recon1.isDeleted },
                v2: { version: v2, state: recon2.state, isDeleted: recon2.isDeleted },
                diff,
            },
            `Comparison between version ${v1} and ${v2} generated successfully`
        )
    );
});

/**
 * Rollback or restore a document to a target version.
 */
export const rollbackDocument = asyncHandler(async (req, res) => {
    const { modelName, documentId } = req.params;
    const Model = mongoose.models[modelName];
    if (!Model) {
        throw new ApiError(httpStatus.BAD_REQUEST, `Model '${modelName}' not found`);
    }

    const targetVersion = parseInt(req.body.targetVersion ?? req.body.version, 10);
    if (isNaN(targetVersion) || targetVersion < 1) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Valid targetVersion is required");
    }

    if (typeof Model.rollbackDocToVersion !== "function") {
        throw new ApiError(httpStatus.BAD_REQUEST, `Model '${modelName}' does not support versioning rollback`);
    }

    const userContext = {
        user: req.user?._id || null,
        ipAddress: req.ip || null,
        origin: resolveRequestOrigin(req, { fallback: null }),
    };

    const result = await Model.rollbackDocToVersion(documentId, targetVersion, userContext);

    res.status(200).json(
        new ApiResponse(
            200,
            result,
            `Document successfully restored to version ${targetVersion} (new revision: v${result.version})`
        )
    );
});

export const decryptField = asyncHandler(async (req, res) => {
    const { cipherText, cipherTexts, items, reason, logId, fieldName, fields } = req.body;

    if (!reason || typeof reason !== "string" || reason.trim().length < 5) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            "A valid justification/reason (minimum 5 characters) is required to decrypt confidential data."
        );
    }

    // Resolve logUrl and build real field path map from RequestLog if logId is provided
    let logUrl = typeof req.body.logUrl === "string" ? req.body.logUrl.trim() : "";
    const logFieldMap = new Map();

    if (logId && mongoose.Types.ObjectId.isValid(logId)) {
        const reqLog = await models.RequestLog.findById(logId).lean();
        if (reqLog) {
            logUrl = reqLog.requestUrl || logUrl;
            const discovered = findEncryptedFieldPaths(reqLog);
            for (const item of discovered) {
                if (item.cipherText && item.fieldName) {
                    logFieldMap.set(item.cipherText, item.fieldName);
                }
            }
        }
    }

    // Helper to normalize and resolve the accurate DB key name
    const resolveFieldName = (rawName, cipher) => {
        if (cipher && logFieldMap.has(cipher)) {
            return logFieldMap.get(cipher);
        }
        if (!rawName || typeof rawName !== "string") return "payload";
        let normalized = rawName.trim();
        // If caller passed body.* or header.*, map to actual RequestLog schema fields
        if (normalized.startsWith("body.")) {
            normalized = `requestBody.${normalized.slice(5)}`;
        } else if (normalized.startsWith("header.")) {
            normalized = `requestHeaders.${normalized.slice(7)}`;
        }
        return normalized;
    };

    // Build the list of decryption tasks: [{ fieldName, cipherText }]
    const decryptionTasks = [];
    const seenCiphers = new Set();

    if (Array.isArray(items) && items.length > 0) {
        for (const it of items) {
            if (it && it.cipherText && !seenCiphers.has(it.cipherText)) {
                decryptionTasks.push({
                    fieldName: resolveFieldName(it.fieldName, it.cipherText),
                    cipherText: it.cipherText,
                });
                seenCiphers.add(it.cipherText);
            }
        }
    } else if (Array.isArray(cipherTexts) && cipherTexts.length > 0) {
        for (let i = 0; i < cipherTexts.length; i++) {
            const ct = cipherTexts[i];
            if (ct && !seenCiphers.has(ct)) {
                const rawFn = Array.isArray(fields) && fields[i] ? fields[i] : (fieldName || `field_${i + 1}`);
                decryptionTasks.push({
                    fieldName: resolveFieldName(rawFn, ct),
                    cipherText: ct,
                });
                seenCiphers.add(ct);
            }
        }
    } else if (cipherText && typeof cipherText === "string") {
        const rawFn = fieldName || (Array.isArray(fields) && fields[0]) || "payload";
        decryptionTasks.push({
            fieldName: resolveFieldName(rawFn, cipherText),
            cipherText,
        });
    }

    // If logId was provided and no tasks were explicitly matched, fallback to all encrypted fields in reqLog
    if (decryptionTasks.length === 0 && logFieldMap.size > 0) {
        for (const [ct, fn] of logFieldMap.entries()) {
            decryptionTasks.push({ fieldName: fn, cipherText: ct });
        }
    }

    if (decryptionTasks.length === 0) {
        throw new ApiError(httpStatus.BAD_REQUEST, "No valid cipherText or items provided to decrypt");
    }

    // Decrypt all fields
    const decryptedResults = [];
    const decryptedFieldNames = [];

    for (const task of decryptionTasks) {
        try {
            const trimmedCipher = String(task.cipherText || "").trim();
            if (trimmedCipher.startsWith("enc2:") || trimmedCipher.startsWith("[ENCRYPTED:enc2:")) {
                throw new Error("Context-bound application keys cannot be decrypted through log viewer.");
            }
            const plainText = decryptText(task.cipherText, config.logEncryptionKey);
            decryptedResults.push({
                fieldName: task.fieldName,
                cipherText: task.cipherText,
                plainText,
            });
            decryptedFieldNames.push(task.fieldName);
        } catch (err) {
            decryptedResults.push({
                fieldName: task.fieldName,
                cipherText: task.cipherText,
                error: err.message,
            });
        }
    }

    const clientIp = getIpDetails(req).clientIp || req.ip || "";

    // Create a SINGLE consolidated audit log entry for this decryption operation
    const auditEntry = await models.DecryptionAuditLog.create({
        logId: logId && mongoose.Types.ObjectId.isValid(logId) ? logId : undefined,
        logUrl,
        fields: decryptedFieldNames.length > 500 ? decryptedFieldNames.slice(0, 500) : decryptedFieldNames,
        fieldsCount: decryptedFieldNames.length,
        fieldName:
            decryptedFieldNames.length > 25
                ? `${decryptedFieldNames.slice(0, 25).join(", ")} ... (+${decryptedFieldNames.length - 25} more)`
                : decryptedFieldNames.join(", "),
        decryptedBy: req.user._id,
        decryptedByEmail: req.user.email,
        reason: reason.trim(),
        ipAddress: clientIp,
        userAgent: req.headers["user-agent"] || "",
    });

    res.status(200).json(
        new ApiResponse(
            200,
            {
                plainText: decryptedResults[0]?.plainText,
                decryptedResults,
                fields: decryptedFieldNames,
                fieldsCount: decryptedFieldNames.length,
                auditLogId: auditEntry._id,
                timestamp: auditEntry.createdAt,
            },
            `Successfully decrypted ${decryptedFieldNames.length} field(s) with a single audit entry recorded.`
        )
    );
});

export const getDecryptionAuditLogs = asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const filter = {};

    if (req.query.search) {
        const searchRegex = { $regex: escapeRegExp(req.query.search.trim()), $options: "i" };
        filter.$or = [
            { decryptedByEmail: searchRegex },
            { reason: searchRegex },
            { logUrl: searchRegex },
            { fieldName: searchRegex },
            { fields: searchRegex },
            { ipAddress: searchRegex },
        ];
    }

    if (req.query.dateFrom || req.query.dateTo) {
        filter.createdAt = {};
        if (req.query.dateFrom) {
            filter.createdAt.$gte = new Date(req.query.dateFrom);
        }
        if (req.query.dateTo) {
            const end = new Date(req.query.dateTo);
            end.setHours(23, 59, 59, 999);
            filter.createdAt.$lte = end;
        }
    }

    const order = req.query.order === "asc" ? 1 : -1;
    const sort = { createdAt: order };

    const [total, audits] = await Promise.all([
        models.DecryptionAuditLog.countDocuments(filter),
        models.DecryptionAuditLog.find(filter)
            .sort(sort)
            .skip(skip)
            .limit(limit)
            .populate("decryptedBy", "email fullName role")
            .lean(),
    ]);

    res.status(200).json(
        new ApiResponse(
            200,
            {
                audits,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit) || 1,
                },
                filters: {
                    search: req.query.search || "",
                    order: req.query.order === "asc" ? "asc" : "desc",
                },
            },
            "Decryption audit logs retrieved successfully"
        )
    );
});

export const getRetentionSettings = asyncHandler(async (req, res) => {
    const settings = await services.dataRetentionService.getSettings();
    res.status(200).json(
        new ApiResponse(200, settings, "Data retention settings retrieved successfully")
    );
});

export const updateRetentionSettings = asyncHandler(async (req, res) => {
    const { scrapeRunsDays, requestLogsDays } = req.body;
    const updated = await services.dataRetentionService.updateSettings({
        scrapeRunsDays,
        requestLogsDays,
    });
    res.status(200).json(
        new ApiResponse(200, updated, "Data retention settings updated successfully")
    );
});

export const runRetentionPurge = asyncHandler(async (req, res) => {
    const result = await services.dataRetentionService.purgeExpiredRecords();
    res.status(200).json(
        new ApiResponse(200, result, "Expired records purged successfully")
    );
});

export const getArchiveSettings = asyncHandler(async (req, res) => {
    const settings = await services.logArchiveService.getSettings();
    res.status(200).json(
        new ApiResponse(200, settings, "GitHub archive settings retrieved successfully")
    );
});

export const updateArchiveSettings = asyncHandler(async (req, res) => {
    const updated = await services.logArchiveService.updateSettings(req.body);
    res.status(200).json(
        new ApiResponse(200, updated, "GitHub archive settings updated successfully")
    );
});

export const testArchiveConnection = asyncHandler(async (req, res) => {
    const result = await services.logArchiveService.testConnection(req.body.token);
    res.status(200).json(
        new ApiResponse(200, result, "GitHub connection verified successfully")
    );
});

export const getArchiveRepos = asyncHandler(async (req, res) => {
    const repos = await services.logArchiveService.getRepos(req.query.token);
    res.status(200).json(
        new ApiResponse(200, repos, "GitHub repositories fetched successfully")
    );
});

export const createArchiveRepo = asyncHandler(async (req, res) => {
    const { name, isPrivate, description, token } = req.body;
    const repo = await services.logArchiveService.createRepo({
        name,
        isPrivate,
        description,
        tokenInput: token,
    });
    res.status(201).json(
        new ApiResponse(201, repo, `Repository '${repo.fullName}' created successfully on GitHub`)
    );
});

export const triggerArchiveDate = asyncHandler(async (req, res) => {
    const { date, purgeFromDb, force } = req.body;
    let result;
    if (!date || date === "yesterday") {
        result = await services.logArchiveService.archiveYesterday({ purgeFromDb, force });
    } else {
        result = await services.logArchiveService.archiveDate(date, { purgeFromDb, force });
    }

    res.status(200).json(
        new ApiResponse(200, result, `Archive operation completed for date ${result.date}`)
    );
});

export const listArchives = asyncHandler(async (req, res) => {
    const archives = await services.logArchiveService.listArchives();
    res.status(200).json(
        new ApiResponse(200, archives, "Archive catalog retrieved successfully")
    );
});

export const queryArchiveLogs = asyncHandler(async (req, res) => {
    const result = await services.logArchiveService.queryArchiveLogs(req.body);
    res.status(200).json(
        new ApiResponse(200, result, "Archive query executed successfully")
    );
});

export const getArchiveStorageStats = asyncHandler(async (req, res) => {
    const stats = await services.logArchiveService.getStorageStats();
    res.status(200).json(
        new ApiResponse(200, stats, "MongoDB storage statistics retrieved successfully")
    );
});

export const getPendingArchiveDates = asyncHandler(async (req, res) => {
    const pending = await services.logArchiveService.getPendingDates();
    res.status(200).json(
        new ApiResponse(200, pending, "Pending unarchived dates retrieved successfully")
    );
});

export const archiveAllPendingDates = asyncHandler(async (req, res) => {
    const result = await services.logArchiveService.archiveAllPendingDates(req.body);
    res.status(200).json(
        new ApiResponse(200, result, "All pending dates archived and purged successfully")
    );
});

export const reclaimStorage = asyncHandler(async (req, res) => {
    const result = await services.logArchiveService.reclaimStorage(req.body);
    res.status(200).json(
        new ApiResponse(200, result, "Collection rebuilt and physical storage reclaimed successfully")
    );
});

const logsController = {
    getAllLogs,
    getLogByFileName,
    getLogsByDate,
    getRecentLogs,
    getSystemStats,
    getDbRequestLogs,
    getDbAuditLogs,
    getAvailableModels,
    getModelDocuments,
    getDocumentHistory,
    getDocumentVersion,
    compareDocumentVersions,
    rollbackDocument,
    decryptField,
    getDecryptionAuditLogs,
    getRetentionSettings,
    updateRetentionSettings,
    runRetentionPurge,
    getArchiveSettings,
    updateArchiveSettings,
    testArchiveConnection,
    getArchiveRepos,
    createArchiveRepo,
    triggerArchiveDate,
    listArchives,
    queryArchiveLogs,
    getArchiveStorageStats,
    getPendingArchiveDates,
    archiveAllPendingDates,
    reclaimStorage,
};

export default logsController;
