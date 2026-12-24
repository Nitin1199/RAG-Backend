import { Router } from "express";

import {
  activateUserController,
  listUsersController,
} from "../controllers/adminController";
import { validateRequest } from "../middleware/validateMiddleware";
import {
  activateUserSchema,
  listUsersSchema,
} from "../validators/adminValidator";

const router = Router();

router.get("/users", validateRequest(listUsersSchema), listUsersController);

router.patch(
  "/users/:userId/activate",
  validateRequest(activateUserSchema),
  activateUserController,
);

export default router;
