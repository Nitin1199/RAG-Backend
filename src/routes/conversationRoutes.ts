
import { Router } from "express";

import {
  createConversationController,
  listConversationsController,
  getConversationController,
  deleteConversationController,
} from "../controllers/conversationController";
import { validateRequest } from "../middleware/validateMiddleware";
import {
  conversationIdSchema,
  listConversationsSchema,
} from "../validators/chatValidator";

const router = Router();

router.post("/", createConversationController);

router.get("/", validateRequest(listConversationsSchema), listConversationsController);

router.get("/:id", validateRequest(conversationIdSchema), getConversationController);

router.delete("/:id", validateRequest(conversationIdSchema), deleteConversationController);

export default router;
