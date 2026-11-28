import dotenv from "dotenv";
import joi from "joi";
import ApiError from "../utils/ApiError.js";

dotenv.config({ path: ".env" });

const INSECURE_DEFAULT_LOG_KEY =
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const envVarSchema = joi
    .object({
        NODE_ENV: joi
            .string()
            .valid("development", "production", "test")
            .default("development")
            .description("Node environment type"),
        PORT: joi.number().default(3000).description("Server port"),
        MONGODB_URI: joi.string().description("MongoDB connection string"),
        DB_NAME: joi.string().default("backend_boilerplate").description("Database name"),
        CORS_ORIGIN: joi.string().default("*").description("CORS origin url"),
        TRUST_PROXY: joi
            .string()
            .allow("")
            .optional()
            .description("Express trust proxy setting (e.g. '1', 'true', 'false')"),

        // JWT & Tokens
        ACCESS_TOKEN_SECRET_KEY: joi
            .string()
            .description("Access token secret key"),
        ADMIN_JWT_SECRET: joi
            .string()
            .description("Admin JWT secret key alias"),
        ACCESS_TOKEN_EXPIRY: joi
            .string()
            .default("15m")
            .description("Access token expiry time"),
        ADMIN_JWT_EXPIRES_IN: joi
            .string()
            .description("Admin JWT expiry time alias"),
        REFRESH_TOKEN_SECRET_KEY: joi
            .string()
            .description("Refresh token secret key"),
        REFRESH_TOKEN_EXPIRY: joi
            .string()
            .default("7d")
            .description("Refresh token expiry time"),
        ADMIN_REFRESH_TOKEN_EXPIRES_IN: joi
            .string()
            .description("Admin refresh token expiry time alias"),
        LOG_ENCRYPTION_KEY: joi
            .string()
            .description("AES-256-GCM secret key for encrypting sensitive request log payloads"),

        // Cookies
        COOKIE_SECRET: joi.string().default("cookie_secret_key").description("Cookie secret"),
        COOKIE_SECURE: joi.boolean().optional().description("Cookie secure flag"),
        COOKIE_SAME_SITE: joi
            .string()
            .valid("lax", "strict", "none")
            .optional()
            .description("Cookie same site"),

        // Threat Mitigation & Security Policy
        MAX_LOGIN_ATTEMPTS: joi.number().default(3).description("Max login attempts before lockout"),
        LOCKOUT_DURATION_HOURS: joi.number().default(24).description("Lockout duration in hours"),
        EMAIL_COOLDOWN_SECONDS: joi.number().default(60).description("Email cooldown in seconds"),
        RATE_LIMIT_LOGIN_MAX: joi.number().default(15).description("Login rate limit hits per min"),
        RATE_LIMIT_EMAIL_MAX: joi.number().default(5).description("Email rate limit hits per min"),
        REQUIRE_EMAIL_VERIFICATION: joi
            .boolean()
            .default(true)
            .description("Require verified email for non-admin users"),

        // Client & Host URLs
        CLIENT_URL: joi.string().default("http://localhost:5173").description("Frontend client URL"),
        SELF_HOST_URL: joi.string().allow("").optional().description("Server self-host URL"),

        // Email / SMTP
        EMAIL_SERVICE: joi.string().allow("").optional().description("Nodemailer email service name"),
        EMAIL_HOST: joi.string().allow("").optional().description("SMTP host"),
        EMAIL_PORT: joi.number().allow("").optional().description("SMTP port"),
        EMAIL_SECURE: joi.boolean().optional().description("SMTP secure SSL/TLS"),
        EMAIL_ID: joi.string().allow("").optional().description("Nodemailer email address"),
        EMAIL_USER: joi.string().allow("").optional().description("Nodemailer email user alias"),
        EMAIL_PASSKEY: joi.string().allow("").optional().description("Nodemailer email passkey"),
        EMAIL_PASS: joi.string().allow("").optional().description("Nodemailer email password alias"),
        EMAIL_PASSWORD: joi.string().allow("").optional().description("Nodemailer email password alias"),
        EMAIL_FROM: joi.string().allow("").optional().description("Sender email address / name"),
        EMAIL_FROM_NAME: joi.string().allow("").optional().description("Sender display name"),
        EMAIL_FROM_EMAIL: joi.string().allow("").optional().description("Sender email address"),
        SMTP_HOST: joi.string().allow("").optional().description("SMTP host"),
        SMTP_PORT: joi.number().allow("").optional().description("SMTP port"),
        SMTP_SECURE: joi.boolean().optional().description("SMTP secure SSL/TLS"),
        SMTP_USER: joi.string().allow("").optional().description("SMTP user"),
        SMTP_PASS: joi.string().allow("").optional().description("SMTP password"),

        // Geolocation / Threat Forensics
        IPINFO_API_TOKEN: joi.string().allow("").optional().description("IPInfo API token"),

        // Cloudinary Media Storage
        CLOUDINARY_CLOUD_NAME: joi
            .string()
            .allow("")
            .optional()
            .description("Cloudinary cloud name"),
        CLOUDINARY_API_KEY: joi.string().allow("").optional().description("Cloudinary api key"),
        CLOUDINARY_API_SECRET: joi
            .string()
            .allow("")
            .optional()
            .description("Cloudinary api secret"),
        CLOUDINARY_FOLDER: joi.string().default("UPLOADS").description("Cloudinary folder name"),

        // OAuth
        GOOGLE_OAUTH_CLIENT_ID: joi
            .string()
            .allow("")
            .optional()
            .description("Google OAuth client id"),
        GOOGLE_OAUTH_CLIENT_SECRET: joi
            .string()
            .allow("")
            .optional()
            .description("Google OAuth client secret"),
        GITHUB_CLIENT_ID: joi
            .string()
            .allow("")
            .optional()
            .description("GitHub OAuth client id"),
        GITHUB_CLIENT_SECRET: joi
            .string()
            .allow("")
            .optional()
            .description("GitHub OAuth client secret"),
        META_CLIENT_ID: joi.string().allow("").optional().description("Meta / Facebook app id"),
        META_CLIENT_SECRET: joi.string().allow("").optional().description("Meta / Facebook app secret"),

        // Admin Bootstrap
        BOOTSTRAP_ADMIN: joi.boolean().default(true).description("Enable bootstrap admin seeding"),
        ADMIN_NAME: joi.string().default("Admin").description("Bootstrap admin name"),
        ADMIN_EMAIL: joi.string().email().default("admin@example.com").description("Bootstrap admin email"),
        ADMIN_PASSWORD: joi.string().default("admin12345").description("Bootstrap admin password"),
    })
    .unknown();

const { value: envVars, error } = envVarSchema
    .prefs({ errors: { label: "key" } })
    .validate(process.env);

if (error) {
    throw new ApiError(500, `ENV config validation error : ${error.message}`);
}

const isProdEnv = envVars.NODE_ENV === "production";
const resolvedJwtSecret = envVars.ACCESS_TOKEN_SECRET_KEY || envVars.ADMIN_JWT_SECRET;
const resolvedLogEncKey = envVars.LOG_ENCRYPTION_KEY || INSECURE_DEFAULT_LOG_KEY;

if (isProdEnv) {
    if (!resolvedJwtSecret) {
        throw new ApiError(
            500,
            "FATAL: ACCESS_TOKEN_SECRET_KEY or ADMIN_JWT_SECRET must be set in production."
        );
    }
    if (!envVars.LOG_ENCRYPTION_KEY || envVars.LOG_ENCRYPTION_KEY === INSECURE_DEFAULT_LOG_KEY) {
        throw new ApiError(
            500,
            "FATAL: A non-default LOG_ENCRYPTION_KEY must be configured in production."
        );
    }
}

const resolvedEmailHost = envVars.SMTP_HOST || envVars.EMAIL_HOST || "";
const resolvedEmailPort = envVars.SMTP_PORT || (envVars.EMAIL_PORT ? Number(envVars.EMAIL_PORT) : undefined);
const resolvedEmailSecure =
    envVars.SMTP_SECURE !== undefined
        ? envVars.SMTP_SECURE
        : envVars.EMAIL_SECURE !== undefined
          ? envVars.EMAIL_SECURE
          : resolvedEmailPort
            ? Number(resolvedEmailPort) === 465
            : false;
const resolvedEmailUser = envVars.SMTP_USER || envVars.EMAIL_ID || envVars.EMAIL_USER || "";
const resolvedEmailPass =
    envVars.SMTP_PASS || envVars.EMAIL_PASSKEY || envVars.EMAIL_PASS || envVars.EMAIL_PASSWORD || "";

const config = {
    env: envVars.NODE_ENV,
    port: envVars.PORT,
    trustProxy: envVars.TRUST_PROXY,
    mongoose: {
        url: envVars.MONGODB_URI,
        dbName: envVars.DB_NAME,
        options: {},
    },
    cors: {
        origin: envVars.CORS_ORIGIN,
    },
    jwt: {
        secret: resolvedJwtSecret,
        expiry: envVars.ACCESS_TOKEN_EXPIRY || envVars.ADMIN_JWT_EXPIRES_IN || "15m",
        refreshSecret: envVars.REFRESH_TOKEN_SECRET_KEY || resolvedJwtSecret,
        refreshExpiry: envVars.REFRESH_TOKEN_EXPIRY || envVars.ADMIN_REFRESH_TOKEN_EXPIRES_IN || "7d",
        cookieOptions: {
            httpOnly: true,
            secure: envVars.COOKIE_SECURE !== undefined ? envVars.COOKIE_SECURE : isProdEnv,
            sameSite: envVars.COOKIE_SAME_SITE || (isProdEnv ? "none" : "lax"),
            path: "/",
        },
    },
    cookies: {
        secret: envVars.COOKIE_SECRET,
        secure: envVars.COOKIE_SECURE !== undefined ? envVars.COOKIE_SECURE : isProdEnv,
        sameSite: envVars.COOKIE_SAME_SITE || (isProdEnv ? "none" : "lax"),
    },
    security: {
        maxLoginAttempts: envVars.MAX_LOGIN_ATTEMPTS,
        lockoutDurationHours: envVars.LOCKOUT_DURATION_HOURS,
        emailCooldownSeconds: envVars.EMAIL_COOLDOWN_SECONDS,
        rateLimitLoginMax: envVars.RATE_LIMIT_LOGIN_MAX,
        rateLimitEmailMax: envVars.RATE_LIMIT_EMAIL_MAX,
        requireEmailVerification: envVars.REQUIRE_EMAIL_VERIFICATION,
    },
    client: {
        url: envVars.CLIENT_URL,
    },
    self: {
        host: {
            url: envVars.SELF_HOST_URL,
        },
    },
    selfHostUrl: envVars.SELF_HOST_URL,
    self_host_url: envVars.SELF_HOST_URL,
    email: {
        service: envVars.EMAIL_SERVICE || "",
        host: resolvedEmailHost,
        port: resolvedEmailPort,
        secure: resolvedEmailSecure,
        id: envVars.EMAIL_ID || envVars.EMAIL_USER || "",
        user: resolvedEmailUser,
        passkey: resolvedEmailPass,
        pass: resolvedEmailPass,
        name: envVars.EMAIL_FROM_NAME || "Enterprise Security",
        from: envVars.EMAIL_FROM || envVars.EMAIL_FROM_EMAIL || envVars.EMAIL_ID || envVars.EMAIL_USER || "",
        smtp: {
            host: resolvedEmailHost,
            port: resolvedEmailPort,
            secure: resolvedEmailSecure,
            user: resolvedEmailUser,
            pass: resolvedEmailPass,
        },
    },
    geolocation: {
        ipinfoToken: envVars.IPINFO_API_TOKEN,
    },
    logEncryptionKey: resolvedLogEncKey,
    cloudinary: {
        cloudName: envVars.CLOUDINARY_CLOUD_NAME,
        apiKey: envVars.CLOUDINARY_API_KEY,
        apiSecret: envVars.CLOUDINARY_API_SECRET,
        folder: envVars.CLOUDINARY_FOLDER,
    },
    google: {
        clientId: envVars.GOOGLE_OAUTH_CLIENT_ID,
        clientSecret: envVars.GOOGLE_OAUTH_CLIENT_SECRET,
    },
    google_client_id: envVars.GOOGLE_OAUTH_CLIENT_ID,
    github: {
        clientId: envVars.GITHUB_CLIENT_ID,
        clientSecret: envVars.GITHUB_CLIENT_SECRET,
    },
    github_client_id: envVars.GITHUB_CLIENT_ID,
    meta: {
        appId: envVars.META_CLIENT_ID,
        appSecret: envVars.META_CLIENT_SECRET,
    },
    admin: {
        bootstrapEnabled: envVars.BOOTSTRAP_ADMIN,
        name: envVars.ADMIN_NAME,
        email: envVars.ADMIN_EMAIL,
        password: envVars.ADMIN_PASSWORD,
    },
};

export default config;
