import nodemailer from "nodemailer";
import config from "./env.config.js";
import logger from "./logger.config.js";

let transporter = null;

const hasValidCredentials = () => {
    const user = config.email?.smtp?.user || config.email?.id || config.email?.user;
    const pass = config.email?.smtp?.pass || config.email?.passkey || config.email?.pass;
    if (!user || !pass) {
        return false;
    }
    if (String(user).includes("your_email") || String(user).includes("example.com")) {
        return false;
    }
    return true;
};

let initialized = false;

export const initTransporter = () => {
    initialized = true;
    const user = config.email?.smtp?.user || config.email?.id || config.email?.user;
    const pass = config.email?.smtp?.pass || config.email?.passkey || config.email?.pass;
    const host = config.email?.smtp?.host || config.email?.host;

    if (!hasValidCredentials()) {
        transporter = null;
        return null;
    }

    if (host) {
        const port = Number(config.email?.smtp?.port || config.email?.port) || 465;
        const secureRaw = config.email?.smtp?.secure !== undefined ? config.email.smtp.secure : config.email?.secure;
        const secure = secureRaw !== undefined ? Boolean(secureRaw) : port === 465;

        transporter = nodemailer.createTransport({
            host,
            port,
            secure,
            auth: { user, pass },
            connectionTimeout: 5000,
            greetingTimeout: 5000,
            socketTimeout: 10000,
            tls: {
                rejectUnauthorized: config.env === "production",
            },
        });
        logger.logMessage("info", `Email transporter initialized with custom SMTP (${host}:${port})`);
    } else {
        const service = config.email?.service || "gmail";
        transporter = nodemailer.createTransport({
            service,
            auth: { user, pass },
            connectionTimeout: 5000,
            greetingTimeout: 5000,
            socketTimeout: 10000,
        });
        logger.logMessage("info", `Email transporter initialized with ${service} (${user})`);
    }

    if (transporter && config.env !== "test") {
        transporter.verify((err) => {
            if (err) {
                logger.logMessage("warn", `SMTP verification notice: ${err.message}`);
            } else {
                logger.logMessage(
                    "info",
                    `SMTP transporter verified and ready (${host ? `${host}:${Number(config.email?.smtp?.port || config.email?.port) || 465}` : config.email?.service || "gmail"})`
                );
            }
        });
    }

    return transporter;
};

initTransporter();

export const getTransporter = () => {
    if (!initialized) {
        initTransporter();
    }
    return transporter;
};
export { transporter };
export default getTransporter;
