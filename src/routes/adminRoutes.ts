import { Router } from "express";

import {
  activateUserController,
  createCatalogEntryController,
  deactivateUserController,
  deleteCatalogEntryController,
  listAccessOptionsController,
  listCatalogController,
  listUsersController,
  reactivateUserController,
  updateCatalogEntryController,
  updateUserAccessController,
} from "../controllers/adminController";
import {
  deleteKnowledgeDocumentController,
  getKnowledgeDocumentController,
  listKnowledgeDocumentsController,
  reindexKnowledgeDocumentController,
  uploadKnowledgeDocumentController,
  uploadKnowledgeDocumentVersionController,
} from "../controllers/knowledgeDocumentController";
import { documentUploadMiddleware } from "../middleware/uploadMiddleware";
import { validateRequest } from "../middleware/validateMiddleware";
import {
  activateUserSchema,
  createCatalogEntrySchema,
  deactivateUserSchema,
  deleteCatalogEntrySchema,
  listAccessOptionsSchema,
  listCatalogSchema,
  listUsersSchema,
  updateCatalogEntrySchema,
} from "../validators/adminValidator";
import {
  knowledgeDocumentIdSchema,
  listKnowledgeDocumentsSchema,
  uploadKnowledgeDocumentSchema,
} from "../validators/knowledgeDocumentValidator";

const router = Router();

router.get("/users", validateRequest(listUsersSchema), listUsersController);

router.get(
  "/access-options",
  validateRequest(listAccessOptionsSchema),
  listAccessOptionsController,
);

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

// Takes the same body as activation.
router.patch(
  "/users/:userId/access",
  validateRequest(activateUserSchema),
  updateUserAccessController,
);

router.get(
  "/catalog/:type",
  validateRequest(listCatalogSchema),
  listCatalogController,
);

router.post(
  "/catalog/:type",
  validateRequest(createCatalogEntrySchema),
  createCatalogEntryController,
);

router.patch(
  "/catalog/:type/:id",
  validateRequest(updateCatalogEntrySchema),
  updateCatalogEntryController,
);

router.delete(
  "/catalog/:type/:id",
  validateRequest(deleteCatalogEntrySchema),
  deleteCatalogEntryController,
);

router.get(
  "/knowledge-documents",
  validateRequest(listKnowledgeDocumentsSchema),
  listKnowledgeDocumentsController,
);

// The upload is parsed first: the validator reads the multipart text fields.
router.post(
  "/knowledge-documents",
  documentUploadMiddleware,
  validateRequest(uploadKnowledgeDocumentSchema),
  uploadKnowledgeDocumentController,
);

router.get(
  "/knowledge-documents/:documentId",
  validateRequest(knowledgeDocumentIdSchema),
  getKnowledgeDocumentController,
);

router.post(
  "/knowledge-documents/:documentId/reindex",
  validateRequest(knowledgeDocumentIdSchema),
  reindexKnowledgeDocumentController,
);

router.post(
  "/knowledge-documents/:documentId/versions",
  documentUploadMiddleware,
  validateRequest(knowledgeDocumentIdSchema),
  uploadKnowledgeDocumentVersionController,
);

router.delete(
  "/knowledge-documents/:documentId",
  validateRequest(knowledgeDocumentIdSchema),
  deleteKnowledgeDocumentController,
);

export default router;
