import { Router } from "express";

import { chatController } from "../controllers/chatController";
import { validateRequest } from "../middleware/validateMiddleware";
import { chatSchema } from "../validators/chatValidator";

const router = Router();

router.post("/", validateRequest(chatSchema), chatController);

export default router;
