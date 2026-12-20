import express from "express";
import ctrl from "./purchaseReturn.controller.js";
import protect from "../../../middlewares/authHandler.js";
import fyScope, { blockIfClosed } from "../../../middlewares/fyScope.js";
import roleGuard from "../../../middlewares/roleGuard.js";

const router = express.Router();

router.use(protect);
router.use(fyScope);

router.get("/", ctrl.getAll);
router.get("/invoice/:invoiceId/returnable", ctrl.getReturnableItems);
router.get("/:id", ctrl.getOne);
router.post("/add", blockIfClosed, ctrl.create);
router.delete("/:id", blockIfClosed, roleGuard("admin", "super_admin"), ctrl.remove);

export default router;
