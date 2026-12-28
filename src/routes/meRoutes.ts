import { Router } from "express";

import {
  meController,
  updateProfileController,
} from "../controllers/meController";
import { validateRequest } from "../middleware/validateMiddleware";
import { updateProfileSchema } from "../validators/meValidator";

const router = Router();

router.get("/", meController);

router.patch(
  "/",
  validateRequest(updateProfileSchema),
  updateProfileController,
);

export default router;
