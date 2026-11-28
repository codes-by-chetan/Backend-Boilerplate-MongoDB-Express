import axios from "axios";

/**
 * Checks if an IP is a local or private address.
 *
 * @param {string} ip
 * @returns {boolean}
 */
export const isLocalOrPrivateIp = (ip) => {
    if (!ip) return true;
    const clean = ip.replace(/^::ffff:/, "").trim();

    if (
        clean === "127.0.0.1" ||
        clean === "localhost" ||
        clean === "::1" ||
        clean === "0.0.0.0"
    ) {
        return true;
    }

    // RFC 1918 Private & Link-Local Ranges
    if (
        clean.startsWith("10.") ||
        clean.startsWith("192.168.") ||
        clean.startsWith("169.254.")
    ) {
        return true;
    }

    if (clean.startsWith("172.")) {
        const secondOctet = parseInt(clean.split(".")[1], 10);
        if (secondOctet >= 16 && secondOctet <= 31) return true;
    }

    return false;
};

/**
 * Resolves geolocation data for an IP address.
 * Uses IPInfo when token is configured and falls back to ip-api.com or graceful local metadata.
 *
 * @param {string} ip
 * @param {{ ipinfoToken?: string }} [options]
 * @returns {Promise<{ city: string, region: string, country: string, isp: string, summary: string }>}
 */
export const getIpGeoLocation = async (ip, options = {}) => {
    if (!ip || isLocalOrPrivateIp(ip)) {
        return {
            city: "Localhost",
            region: "Internal Network",
            country: "Local / Development",
            isp: "Internal Subnet",
            summary: "Local Development / Intranet Environment",
        };
    }

    const cleanIp = ip.replace(/^::ffff:/, "").trim();

    if (options.ipinfoToken) {
        try {
            const geoRes = await axios.get(
                `https://ipinfo.io/${encodeURIComponent(cleanIp)}?token=${encodeURIComponent(options.ipinfoToken)}`,
                { timeout: 3000 }
            );
            if (geoRes.data) {
                const { city, region, country, org } = geoRes.data;
                const parts = [city, region, country].filter(Boolean);
                return {
                    city: city || "Unknown",
                    region: region || "Unknown",
                    country: country || "Unknown",
                    isp: org || "Unknown",
                    summary: parts.join(", ") || "Unknown Location",
                };
            }
        } catch (_) {
            // Fall through to ip-api fallback
        }
    }

    try {
        const response = await axios.get(
            `http://ip-api.com/json/${encodeURIComponent(cleanIp)}?fields=status,message,country,regionName,city,isp`,
            { timeout: 2000 }
        );

        if (response.data && response.data.status === "success") {
            const { city, regionName, country, isp } = response.data;
            const parts = [city, regionName, country].filter(Boolean);
            return {
                city: city || "Unknown",
                region: regionName || "Unknown",
                country: country || "Unknown",
                isp: isp || "Unknown",
                summary: parts.join(", ") || "Unknown Location",
            };
        }
    } catch (_) {
        // Fallback gracefully on timeout or network error
    }

    return {
        city: "Unknown",
        region: "Unknown",
        country: "Unknown",
        isp: "Unknown",
        summary: "Location unavailable (Lookup timed out)",
    };
};

export default getIpGeoLocation;
