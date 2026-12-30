import mongoose, { Schema } from "mongoose";

const requestLogSchema = new Schema(
    {
        requestType: { type: String, required: true },
        requestStatus: { type: String, required: true },
        errors: { type: String },
        errorDetails: { type: Object },
        durationMs: { type: Number },
        ipAddress: { type: Object, required: true },
        origin: { type: String, required: true },
        userAgent: { type: String },
        browser: { type: String },
        clientInfo: { type: Object },
        requestMethod: { type: String, required: true },
        requestUrl: { type: String, required: true },
        requestHeaders: { type: Object },
        requestBody: { type: Object },
        responseStatus: { type: Number },
        responseBody: { type: Object },
        isSuspicious: { type: Boolean, default: false },
        suspiciousReason: { type: String, default: null },
        suspiciousDetails: { type: Object },
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    },
    {
        timestamps: true,
        suppressReservedKeysWarning: true,
    }
);

// Indexes for fast sorted queries and pagination without memory sort errors
requestLogSchema.index({ createdAt: -1 });
requestLogSchema.index({ requestStatus: 1, createdAt: -1 });
requestLogSchema.index({ isSuspicious: 1, createdAt: -1 });
requestLogSchema.index({ suspiciousReason: 1, createdAt: -1 });
requestLogSchema.index({ requestMethod: 1, createdAt: -1 });
requestLogSchema.index({ responseStatus: 1, createdAt: -1 });
requestLogSchema.index({ requestUrl: 1, createdAt: -1 });
requestLogSchema.index({ origin: 1, createdAt: -1 });
requestLogSchema.index({ browser: 1, createdAt: -1 });
requestLogSchema.index({ durationMs: -1, createdAt: -1 });
// Default 7-day automatic retention index (configurable dynamically via dataRetention service)
requestLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

const RequestLog = mongoose.model("RequestLog", requestLogSchema);
export default RequestLog;
