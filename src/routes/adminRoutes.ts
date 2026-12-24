import { Router } from "express";

import {
  activateUserController,
  deactivateUserController,
  listUsersController,
  reactivateUserController,
} from "../controllers/adminController";
import { validateRequest } from "../middleware/validateMiddleware";
import {
  activateUserSchema,
  deactivateUserSchema,
  listUsersSchema,
} from "../validators/adminValidator";

const router = Router();

router.get("/users", validateRequest(listUsersSchema), listUsersController);

router.patch(
  "/users/:userId/activate",
  validateRequest(activateUserSchema),
  activateUserController,
);

router.patch(
  "/users/:userId/deactivate",
  validateRequest(deactivateUserSchema),
  deactivateUserController,
);

// Takes the same body as activation: access is assigned again.
router.patch(
  "/users/:userId/reactivate",
  validateRequest(activateUserSchema),
  reactivateUserController,
);

export default router;
