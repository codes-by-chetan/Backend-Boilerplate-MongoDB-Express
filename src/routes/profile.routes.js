import express from "express";
import controllers from "../controllers/index.js";
import authMiddleware, { optionalAuth } from "../middlewares/auth.middleware.js";
import { upload } from "../middlewares/index.js";

const router = express.Router();

router.get("/me/details", authMiddleware, controllers.userController.getMyFullProfile);
router.put("/me", authMiddleware, controllers.userController.updateUserProfile);
router.put("/update", authMiddleware, controllers.userController.updateUserProfile);
router.post(
    "/avatar",
    authMiddleware,
    upload.fields([{ name: "avatar", maxCount: 1 }]),
    controllers.userController.updateUserAvatar
);
router.delete("/avatar", authMiddleware, controllers.userController.removeUserAvatar);
router.get("/:userId", optionalAuth, controllers.userController.getUserFullProfileById);

const profileRouter = router;
export default profileRouter;
