# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev            # tsx watch src/server.ts (Express API on PORT, default 3000)
npm run build          # tsc -> dist/
npm start              # node dist/server.js
npm run index:manage   # tsx src/scripts/manageSearchIndex.ts
npm run catalog:seed   # dry run; `-- --apply` creates and fills the access catalog
npx tsx src/tests/<file>.ts   # run one of the ad-hoc test scripts
```

`npm test` runs `src/tests/**/*.test.ts` with Node's built-in test runner against an in-memory Cosmos fake, with no live calls. There is no linter. The other files in `src/tests/` are standalone scripts that call real Azure/Cosmos/LLM services and print results. Some run on import (`testRagConversation.ts`, `testUser.ts`, `test-openRouter.ts`), so they spend real API calls.

Config comes from `.env` (gitignored). `src/config/env.ts` throws `Missing environment variable: <NAME>` at import time if any variable is missing, and **all** are required: the `FOUNDRY_*`, `AZURE_SEARCH_*` (including `AZURE_SEARCH_SEMANTIC`, the semantic configuration name), `OPENROUTER_*`, `LLM_PROVIDER`, `COSMOS_*` and `AZURE_STORAGE_*` variables. Even if you only use one LLM provider, the other's variables must still be set. Optional: `PORT`, `CLIENT_ORIGIN` (CORS, defaults to `http://localhost:5173`).

## Architecture

Express 5 + TypeScript ESM API for a RAG chatbot over Azure AI Search, with conversation history in Cosmos DB.

**Request flow** (`POST /api/chat`): `app.ts` middleware (helmet, cors, json, pino logger, request id, `mockAuthMiddleware`) → `validateRequest(zod)` → `chatController` → `ragService.askQuestion` (`src/services/ragService.ts`). That function:
1. Creates a conversation if no `conversationId` was given, then loads recent history *before* saving the new user message.
2. If there is history, rewrites the question into a standalone search query (`contextualizeQuestion`). The search uses the rewritten query, but the final answer is generated from the original question.
3. `searchDocuments` (`vectorSearchService.ts`) embeds the query and runs a hybrid (keyword + vector) search with semantic reranking.
4. Builds an XML-ish context (`<conversation_history>`, `<retrieved_documents>`) and calls `generateLLMResponse`, then stores the assistant message together with its sources.

**LLM provider switch**: `llmService.ts` dispatches on `LLM_PROVIDER` (`azure` | `openrouter`) to `azureFoundryService.ts` or `openRouterService.ts`. A new provider needs both a `contextualize…` and a `generate…` function wired into both switches. The system prompt is in `src/prompts/ragPrompt.ts`.

**Authorization is enforced inside the search query.** `buildAuthorizationFilter` in `vectorSearchService.ts` builds an OData filter from the server-side `UserContext` (`req.user`). Documents are limited to the user's `businessUnit`, and to `accessLevel` `public`, `internal` (employees only), or `confidential`/`restricted` (only with a matching entry in `accessGroups`). Never build this filter from client input. `mockAuthMiddleware` currently hard-codes one user (`user-001`, Engineering) for every request. The test scripts reuse the same user.

**Persistence layers**: controllers → `conversationService` → repositories (`conversationRepository`, `messageRepository`) → Cosmos containers from `config/cosmos.ts`. Conversations are partitioned by `userId` (`.item(id, userId)`), which scopes every read to the owning user. `server.ts` calls `initializeCosmos()` at startup, which only checks that the database and containers exist. They are not created, so provision them first. `knowledge-documents` (partition key `/documentId`, `COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER`) is checked at startup and written by the document upload. `MAX_HISTORY_MESSAGES` (10) caps the history sent to the LLM.

**Conversation list, titles, `updatedAt`.** `GET /api/conversations` pages with Cosmos continuation tokens (`conversationRepository.findPageByUser`: single-partition `ORDER BY c.updatedAt DESC`, one `fetchNext()`, summary fields only; default 20, max 50, set in `config/pagination.ts`). `addMessage` does one conditional PATCH via `conversationRepository.recordActivity`: it bumps `updatedAt` and sets `title` (first user question, `utils/conversationTitle.ts`) only `IF NOT IS_DEFINED(c.title)`, so a title is never overwritten even under concurrent requests. Do not reintroduce whole-document `replace` for these updates. `validateRequest` puts the parsed query on `res.locals.validatedQuery` because Express 5's `req.query` is read-only. Deleting a conversation removes messages first, then the conversation, so a failed delete can be retried; there is no cross-container transaction.

**Admin API.** `GET /api/admin/users?status=pending|deactivated` pages a cross-partition query, which needs `enableQueryControl` to get continuation tokens: pages may be short or empty, and the token is HMAC-signed (`utils/pageToken.ts`). Users have a `status` (`PENDING`/`ACTIVE`/`DEACTIVATED`); always read it through `userStatus` (`utils/userStatus.ts`), which handles profiles without it. Status changes go through `changeUserStatus` in `adminService`: an ETag-checked patch that saves the audit entry as `pendingAudit` on the user, later copied to the `user-audit-logs` container (partition key `/targetUserId`) and cleared. A failed copy returns `auditRecorded: false`, is retried by `server.ts`, and blocks further changes to that user. Admins cannot be deactivated through the API (the patch condition enforces it, which protects the last admin under concurrency), and reactivation resets `roles`. See `docs/user-onboarding.md`.

**Access catalog.** Business units and access groups live in the Cosmos `access-catalog` container (partition key `/type`, unique key `/labelKey`), managed through `/api/admin/catalog/:type` (`accessCatalogService`). Users and search documents store the entry's permanent `id`; only `label` can be renamed, so never store or compare labels. Inactive entries cannot be newly assigned but still grant access. Delete is refused while active users, non-`DELETED` knowledge documents or indexed chunks use the ID. Responses add `…Label` fields through `accessLabels`. An active user's access is changed with `PATCH /api/admin/users/:userId/access`.

**Blob storage.** `services/blobStorageService.ts` stores uploaded files (`.txt`/`.md`, max 1 MB) at `{documentId}/v{version}/original.{ext}` in a private container. `documentId` must be a `randomUUID()` value, and an existing blob is never overwritten. Never log a Storage SDK error object: it carries the signed request.

**Document upload.** `POST /api/admin/knowledge-documents` (multipart: `file`, `title`, `description`, `businessUnit`, `accessLevel`, `accessGroups` as a JSON array of IDs) is parsed in memory by `middleware/uploadMiddleware.ts`, then `services/knowledgeDocumentUploadService.ts` stores the blob and creates a `PENDING` record, returning 202. If the record cannot be created the new blob is deleted; if that also fails it is logged with `event: "orphaned_document_blob"`.

**Document list.** `GET /api/admin/knowledge-documents` (query: `businessUnit`, `accessLevel`, `status`, `search`, `limit` default 20 max 100, `continuationToken`) returns `{ items, continuationToken }`, newest first. The query is cross-partition, so a page may be short or empty; only a `null` token ends the list, and a token works only with the filters it came from. Items never include the blob name or content hash.

**Document actions** (`services/knowledgeDocumentActionService.ts`). `GET /api/admin/knowledge-documents/:documentId` adds `previousVersions`. `POST …/:documentId/reindex` and `POST …/:documentId/versions` (multipart `file`) work on `INDEXED` or `FAILED` documents and set `PENDING`. `DELETE …/:documentId` goes `DELETING`, removes the chunks and every version's blob, then `DELETED` (the record is kept and hidden from the list unless `status=DELETED`); a `PROCESSING` document is refused, and a `DELETING` one can be deleted again. Every status change is appended to `statusHistory` (read it through `utils/statusHistory.ts`, which rebuilds it for older records); only the details endpoint returns it, the list returns `statusSince`. `indexedVersion` names the version in the index: the worker clears it only when it starts replacing chunks, so a failure before that leaves the earlier version searchable.

**Document processing.** `server.ts` starts `workers/knowledgeDocumentWorker.ts`, which polls for `PENDING` documents and stale `PROCESSING` ones and runs them one at a time through `services/knowledgeDocumentProcessingService.ts` (download, check the hash, `ingestDocument`, then `INDEXED` or `FAILED`). A claim is `PROCESSING` plus its `attemptCount` and `processingStartedAt`; the latter is renewed during processing, so it is a heartbeat. All writes are ETag-checked, and the `checkpoint` option of `ingestDocument` stops a worker that lost its claim before it changes the index. `FAILED` is not retried automatically. A failed cleanup is logged with `event: "search_cleanup_failed"`. Optional settings (`config/documentProcessing.ts`): `DOCUMENT_POLL_INTERVAL_MS` (10000), `DOCUMENT_MAX_ATTEMPTS` (3), `DOCUMENT_STALE_TIMEOUT_MS` (900000). Running the server processes real pending documents. Catalog entries cannot be deleted while a document that is not `DELETED` uses them.

**Ingestion is not exposed over HTTP.** The worker calls it, and it can also be called from a script (`businessUnit` and `accessGroups` must be catalog IDs): `documentIngestionService.ingestDocument(documentId, title, text, businessUnit, accessLevel, accessGroups)` chunks the text (~1000 characters, 150 overlap, `chunkingService.ts`), embeds each chunk (`text-embedding-3-small`, 1536 dimensions, checked in several places), deletes the document's existing chunks, then uploads in batches (`searchDocumentService.ts`: `uploadChunks`, `deleteDocumentChunks`). A failed upload removes the document from the index; `IngestionCleanupError` means that removal failed too. `accessLevel` is lowercase, and the business unit and groups must be active (`assertDocumentAccess`). The commented-out `main()` blocks in `src/index.ts` show the usage; `index.ts` itself is a leftover scratch file, not the entry point (`server.ts` is). The index schema, including the vector and semantic configuration, is in `searchIndexService.ts`. `src/scripts/manageSearchIndex.ts` (list / backfill / delete) is driven by constants edited at the top of the file (`ACTION`, `DRY_RUN`, `DELETE_CONFIRMATION`), not by CLI arguments. `DRY_RUN` is currently `false`, so check it before running a backfill.

## Conventions and gotchas

- `tsconfig` uses `module: preserve` / `moduleResolution: bundler`, so imports have no `.js` extension. The code must run through `tsx`. `npm run build` followed by `npm start` runs plain `node` on the `dist/` output, which will fail on these extensionless imports (see README "Development notes").
- `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` are on. Optional properties cannot be assigned `undefined`; spread them in conditionally, as in the `filter` handling in `vectorSearchService.ts`.
- Route handlers are wrapped in `asyncHandler`. Throw `AppError` for HTTP errors; `errorMiddleware` formats the response.
- Log with the pino `logger` and use `logger.child({ requestId })`. Don't log user IDs, groups or the authorization filter; log request paths through `redactPath` (`utils/redactPath.ts`).
- `README.md` is partly out of date. It describes the early CLI-style prototype (vector-only search, `index.ts` as the entry point, 7 env variables, hybrid search and filtering as "planned"). The code now has the Express API, hybrid search with semantic reranking, access filtering and Cosmos. Trust the code over the README.
