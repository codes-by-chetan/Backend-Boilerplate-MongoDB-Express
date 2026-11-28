const normalizeIp = (ip) => {
    if (!ip || typeof ip !== "string") return ip || null;
    const trimmed = ip.trim();
    if (trimmed.startsWith("::ffff:")) {
        return trimmed.slice(7);
    }
    return trimmed;
};

const getIpDetails = (req) => {
    if (!req) return { clientIp: null };
    const headers = req.headers || {};
    // Rely on Express's trust-proxy-validated req.ip rather than raw spoofable X-Forwarded-For
    const resolvedIp = normalizeIp(req.ip || req.socket?.remoteAddress || null);
    return {
        clientIp: resolvedIp,
        xForwardedFor: headers["x-forwarded-for"] || "",
        xRealIp: headers["x-real-ip"] || "",
        xClientIp: headers["x-client-ip"] || "",
        cfConnectingIp: normalizeIp(headers["cf-connecting-ip"]) || "",
        remoteAddress: normalizeIp(req.socket?.remoteAddress || ""),
        reqIP: normalizeIp(req.ip),
    };
};

export default getIpDetails;
