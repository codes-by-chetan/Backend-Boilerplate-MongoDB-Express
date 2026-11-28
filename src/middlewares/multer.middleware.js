import multer from "multer";
import path from "path";
import fs from "fs";

const tempImagesDir = path.join(process.cwd(), "public", "temp", "images");

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        fs.mkdirSync(tempImagesDir, { recursive: true });
        cb(null, "./public/temp/images");
    },
    filename: (req, file, cb) => {
        const userString =
            req.user?.fullNameString ||
            (typeof req.user?.fullName === "string" ? req.user.fullName : "") ||
            (req.user?.fullName
                ? `${req.user.fullName.firstName || ""} ${req.user.fullName.lastName || ""}`.trim()
                : "") ||
            req.user?.userName ||
            "user";
        const rawName =
            req.body?.title ||
            req.body?.name ||
            req.body?.fullName ||
            userString;
        const cleanName = String(rawName)
            .replace(/['"\s]+/g, "_")
            .replace(/[^a-zA-Z0-9_-]/g, "");
        const ext = path.extname(file.originalname || "") || ".png";
        cb(null, `${cleanName || "upload"}_${Date.now()}${ext}`);
    },
});

export const upload = multer({ storage });
export const memoryUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 100 * 1024 * 1024 },
});
