
import { Router } from "express";

import {
  createConversationController,
  getConversationController,
  deleteConversationController,
} from "../controllers/conversationController";
import { validateRequest } from "../middleware/validateMiddleware";
import { conversationIdSchema } from "../validators/chatValidator";

const router = Router();

router.post("/", createConversationController);

router.get("/:id", validateRequest(conversationIdSchema), getConversationController);

router.delete("/:id", validateRequest(conversationIdSchema), deleteConversationController);

export default router;
