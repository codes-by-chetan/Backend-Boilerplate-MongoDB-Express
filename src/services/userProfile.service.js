import models from "../models/index.js";
import ApiError from "../utils/ApiError.js";
import httpStatus from "http-status";
import { uploadOnCloudinary } from "../utils/cloudinary.js";
import { v2 as cloudinary } from "cloudinary";
import userService from "./user.service.js";
import config from "../config/env.config.js";
import logger from "../config/logger.config.js";
import fs from "fs/promises";
import path from "path";

/**
 * Upload and update user avatar via Cloudinary with local static storage fallback.
 *
 * @param {Object} req - Express request containing multer file
 * @returns {Promise<Object>} The updated avatar object
 */
const updateAvatar = async (req) => {
    const avatarFile = req.files?.avatar?.[0] || req.file;
    const avatarLocalPath = avatarFile?.path;

    if (!avatarLocalPath) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Avatar file is required.");
    }

    let avatarData = null;

    if (
        config.cloudinary?.cloudName &&
        config.cloudinary?.apiKey &&
        config.cloudinary?.apiSecret &&
        !String(config.cloudinary.cloudName).includes("your_cloudinary")
    ) {
        try {
            const cloudinaryRes = await uploadOnCloudinary(avatarLocalPath, "avatars");
            if (cloudinaryRes?.url) {
                avatarData = {
                    url: cloudinaryRes.secure_url || cloudinaryRes.url,
                    publicId: cloudinaryRes.public_id,
                };
            }
        } catch (err) {
            logger.logMessage("warn", `Cloudinary avatar upload failed, falling back to local storage: ${err?.message || err}`);
        }
    }

    if (!avatarData) {
        const ext = path.extname(avatarFile.originalname || "") || ".png";
        const filename = `avatar_${req.user._id}_${Date.now()}${ext}`;
        const targetDir = path.join(process.cwd(), "public", "uploads", "avatars");
        await fs.mkdir(targetDir, { recursive: true });
        const targetPath = path.join(targetDir, filename);

        await fs.copyFile(avatarLocalPath, targetPath);
        await fs.unlink(avatarLocalPath).catch(() => {});

        avatarData = {
            url: `/uploads/avatars/${filename}`,
            publicId: filename,
        };
    }

    let userProfile = await models.UserProfile.findOne({
        user: req.user._id,
    });
    if (!userProfile) {
        userProfile = await models.UserProfile.create({
            user: req.user._id,
            displayName:
                req.user.fullNameString ||
                `${req.user.fullName?.firstName || ""} ${req.user.fullName?.lastName || ""}`.trim() ||
                req.user.userName ||
                "User",
            isPublic: true,
            createdBy: req.user._id,
        });
    }

    userProfile.avatar = avatarData;
    userProfile.updatedBy = req.user._id;
    await userProfile.save();

    await models.User.updateOne(
        { _id: req.user._id },
        { $set: { profile: userProfile._id } }
    );

    return userProfile.avatar;
};

/**
 * Remove user avatar from Cloudinary / local storage and profile document.
 *
 * @param {string} userId
 * @returns {Promise<null>}
 */
const removeAvatar = async (userId) => {
    const userProfile = await models.UserProfile.findOne({ user: userId });
    if (!userProfile) {
        throw new ApiError(httpStatus.NOT_FOUND, "User profile not found.");
    }

    if (userProfile.avatar?.publicId) {
        if (config.cloudinary?.cloudName && !String(config.cloudinary.cloudName).includes("your_cloudinary")) {
            try {
                await cloudinary.uploader.destroy(userProfile.avatar.publicId);
            } catch (_) {}
        }
        const safeName = path.basename(userProfile.avatar.publicId);
        const localPath = path.join(process.cwd(), "public", "uploads", "avatars", safeName);
        await fs.unlink(localPath).catch(() => {});
    }

    userProfile.avatar = undefined;
    userProfile.updatedBy = userId;
    await userProfile.save();

    return null;
};

/**
 * Get profile by user ID.
 *
 * @param {string} userId
 * @returns {Promise<Object>}
 */
const getUserProfile = async (userId) => {
    const userProfile = await models.UserProfile.findByUserId(userId);
    if (!userProfile) {
        throw new ApiError(httpStatus.NOT_FOUND, "User profile not found.");
    }
    return userProfile;
};

/**
 * View another user's public profile.
 *
 * @param {Object} req - Express request
 * @returns {Promise<Object>}
 */
const viewOtherUserProfile = async (req) => {
    const viewer = req.user;
    const profileOwnerId = req.params.userId;
    const isSelf = viewer?._id?.toString() === String(profileOwnerId);

    if (isSelf) {
        return userService.getUserProfileDetails(viewer);
    }

    const user = await userService.findUserById(profileOwnerId);
    if (!user) {
        throw new ApiError(httpStatus.NOT_FOUND, "User not found.");
    }

    let userProfile = await models.UserProfile.findByUserId(profileOwnerId);
    if (!userProfile) {
        const defaultName = (
            user.fullNameString ||
            `${user.fullName?.firstName || ""} ${user.fullName?.lastName || ""}`.trim() ||
            user.userName ||
            "User"
        ).trim();

        userProfile = await models.UserProfile.create({
            user: user._id,
            displayName: defaultName,
            bio: "",
            isPublic: true,
            createdBy: user._id,
        });
        user.profile = userProfile._id;
        await user.save();
    }

    if (!userProfile.isPublic && viewer?.role !== "admin") {
        return {
            id: user._id,
            fullNameString: user.fullNameString,
            displayName: userProfile.displayName,
            avatar: userProfile.avatar,
            isPublic: false,
        };
    }

    return {
        id: user._id,
        fullName: user.fullName,
        email: userProfile.isPublic ? user.email : undefined,
        userName: user.userName,
        fullNameString: user.fullNameString,
        profile: {
            avatar: userProfile.avatar,
            bio: userProfile.bio,
            displayName: userProfile.displayName,
            socialLinks: userProfile.socialLinks,
            preferences: userProfile.preferences,
            isPublic: userProfile.isPublic,
            isVerified: userProfile.isVerified,
        },
        createdAt: user.createdAt,
    };
};

/**
 * Update or create user profile.
 *
 * @param {Object} profileData
 * @param {string} userId
 * @returns {Promise<Object>}
 */
const updateUserProfile = async (profileData, userId) => {
    if (!userId) {
        throw new ApiError(
            httpStatus.UNAUTHORIZED,
            "User authentication required."
        );
    }

    const updatedProfile = await models.UserProfile.upsertProfile(
        userId,
        profileData,
        userId
    );

    if (!updatedProfile) {
        throw new ApiError(
            httpStatus.INTERNAL_SERVER_ERROR,
            "Failed to update profile."
        );
    }

    return updatedProfile;
};

const userProfileService = {
    updateAvatar,
    removeAvatar,
    getUserProfile,
    updateUserProfile,
    viewOtherUserProfile,
};

export default userProfileService;
