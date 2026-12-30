# Azure Foundry Chatbot

A Retrieval-Augmented Generation (RAG) API built with TypeScript, Express and Azure. It answers questions from your organization's documents, and only from documents the signed-in user is allowed to read.

Administrators upload documents and manage users. Users ask questions in conversations and get answers with their sources.

## Services

| Service | Used for | Required |
| --- | --- | --- |
| **Azure AI Foundry** | Embeddings (`text-embedding-3-small`, 1536 dimensions), and chat when `LLM_PROVIDER=azure` | Yes |
| **OpenRouter** | Chat when `LLM_PROVIDER=openrouter` | Its variables must be set either way |
| **Azure AI Search** | Chunk index: hybrid search (keyword + vector) with semantic reranking | Yes |
| **Azure Cosmos DB** | Conversations, messages, users, audit log, access catalog and document records | Yes |
| **Azure Blob Storage** | Original uploaded files and their versions | Yes |
| **Azure AI Document Intelligence** | Layout extraction from PDF and DOCX | Yes |
| **Azure AI Language** | PII detection or redaction in chat | Only if `PII_MODE` is not `off` |
| **Auth0** | Sign-in (access tokens) and the `access:rag` permission | Yes |

## Architecture

```mermaid
flowchart LR
    C["Client<br/>(default origin localhost:5173)"] -->|access token| API["Express API"]
    A["Auth0"] -.->|signing keys| API
    API --> DB[("Cosmos DB")]
    API --> BLOB[("Blob Storage")]
    API --> S[("AI Search")]
    API --> LLM["Foundry or OpenRouter"]
    API --> PII["AI Language (optional)"]
    W["Document worker<br/>(same process)"] --> BLOB
    W --> DI["Document Intelligence"]
    W --> EMB["Foundry embeddings"]
    W --> S
    W --> DB
```

## Workflow

### 1. User onboarding

1. A user signs in with Auth0 and calls the API. A `PENDING` profile is created and the request gets `403`.
2. An administrator activates the user and assigns a business unit, the employee flag and access groups.
3. The user's next request succeeds.

See [docs/user-onboarding.md](docs/user-onboarding.md) for the Auth0 setup, the first administrator and the admin API.

### 2. Document ingestion

```mermaid
flowchart TD
    U["Admin uploads a file<br/>with title, business unit and access level"] --> B["Store the file in Blob Storage<br/>create a PENDING record, return 202"]
    B --> P["Worker picks it up: PROCESSING<br/>download and check the hash"]
    P --> T{"File type"}
    T -->|TXT, MD| X["Read the text"]
    T -->|PDF, DOCX| D["Document Intelligence<br/>layout analysis"]
    X --> K["Chunk"]
    D --> K
    K --> E["Embed each chunk"]
    E --> I["Replace the document's chunks in AI Search"]
    I --> OK["INDEXED"]
    P -. error .-> F["FAILED"]
```

- **File limits:** `.txt` and `.md` up to 1 MB; `.pdf` and `.docx` up to 4 MB. By default a PDF may have 2 pages (the free-tier cap) and a DOCX 60,000 characters.
- **Chunking:** about 1,000 characters with 150 overlap. PDF and DOCX are split by heading, paragraph and table.
- **DOCX completeness:** the extracted text is checked word for word against the file. Hidden text, tracked changes, charts, SmartArt, equations and symbol fonts cause the file to be refused. Headers, footers and automatic list numbers are not indexed.
- **Failures:** a `FAILED` document is not retried automatically. Reindex it or upload a new version.
- **Versions and deletion:** an indexed or failed document can get a new version or be reindexed. Deleting removes its chunks and files and keeps the record as `DELETED`.

### 3. Question answering (`POST /api/chat`)

```mermaid
flowchart TD
    Q["Question + optional conversationId"] --> AU["Verify token, load the user's profile"]
    AU --> P["PII check<br/>(if enabled)"]
    P --> H["Load recent history<br/>remove answers the user may no longer read"]
    H --> R["With history: rewrite into a standalone search query"]
    R --> S["AI Search: hybrid + semantic rerank<br/>filtered by the user's access, top 8"]
    S --> TH{"Any chunk with<br/>rerank score 2.0 or more?"}
    TH -->|Yes| CTX["Fit chunks into the token budget<br/>answer from documents and history"]
    TH -->|No| CONV["Answer from the conversation only<br/>no sources"]
    CTX --> SAVE["Store and return the answer"]
    CONV --> SAVE
```

- **Token budget:** at most 3,000 estimated tokens of document text within an 8,000-token input budget.
- **History:** the model receives up to 10 earlier messages.
- **Retries:** send the same `idempotencyKey` (a UUID, with a `conversationId`) to retry a question without storing or generating it twice.

## Access control

The filter is built on the server from the user's stored profile and applied inside the search query, so unauthorized chunks never reach the model. A user sees only documents in their own business unit, and within it:

| Access level | Who can read it |
| --- | --- |
| `public` | Everyone in the business unit |
| `internal` | Employees |
| `confidential`, `restricted` | Members of at least one of the document's access groups |

Stored answers are checked again when they are read or reused. If the user has lost access to a document behind an answer, the answer is withheld.

Business units and access groups come from an access catalog that administrators manage. Profiles and documents store the entry's ID, so labels can be renamed safely.

### PII protection

| `PII_MODE` | Behavior |
| --- | --- |
| `off` (default) | No PII processing |
| `detect` | Logs category counts for the question and continues. A failed check is ignored. |
| `redact` | Replaces PII in the question and in the history sent on with placeholders. A failed check fails the request. |

Retrieved document text and generated answers are not scanned.

## API

All `/api` routes need `Authorization: Bearer <access token>` and an active user. `/api/admin` also needs the `admin` role.

| Route | Purpose |
| --- | --- |
| `GET /health` | Health check (no sign-in) |
| `POST /api/chat` | Ask a question (up to 2,000 characters) |
| `GET /api/conversations`, `POST /api/conversations` | List (paged) or create conversations |
| `GET /api/conversations/:id`, `DELETE /api/conversations/:id` | Read or delete a conversation |
| `GET /api/me`, `PATCH /api/me` | Own profile; change own name |
| `GET /api/admin/users` | List users by status |
| `PATCH /api/admin/users/:userId/{activate,deactivate,reactivate,access}` | Manage a user |
| `GET /api/admin/access-options` | Assignable business units and access groups |
| `/api/admin/catalog/:type` | List, create, update and delete catalog entries |
| `GET /api/admin/knowledge-documents`, `POST /api/admin/knowledge-documents` | List or upload documents |
| `GET /api/admin/knowledge-documents/:documentId`, `DELETE …/:documentId` | Details or delete |
| `POST /api/admin/knowledge-documents/:documentId/reindex` | Reindex |
| `POST /api/admin/knowledge-documents/:documentId/versions` | Upload a new version |

Upload example (`accessGroups` is a JSON array of catalog IDs):

```bash
curl -X POST http://localhost:3000/api/admin/knowledge-documents \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -F "file=@sample-data/finance-policy.txt;type=text/plain" \
  -F "title=Finance policy" \
  -F "description=Finance rules and approvals" \
  -F "businessUnit=<business-unit-id>" \
  -F "accessLevel=internal" \
  -F 'accessGroups=[]'
```

## Getting started

### Prerequisites

- Node.js 22 or later
- The services in the [table above](#services)

### 1. Install

```bash
npm install
```

### 2. Configure

Create `.env` in the project root:

```env
# Azure AI Foundry (endpoint without /openai/v1)
FOUNDRY_ENDPOINT=https://<resource>.services.ai.azure.com
FOUNDRY_API_KEY=
FOUNDRY_DEPLOYMENT=<chat-deployment-name>
FOUNDRY_EMBEDDING_DEPLOYMENT=<embedding-deployment-name>

# Chat provider: azure or openrouter
LLM_PROVIDER=azure
LLM_MAX_OUTPUT_TOKENS=1500
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
OPENROUTER_API_KEY=
OPENROUTER_MODEL=

# Azure AI Search
AZURE_SEARCH_ENDPOINT=https://<service>.search.windows.net
AZURE_SEARCH_ADMIN_KEY=
AZURE_SEARCH_INDEX=<index-name>
AZURE_SEARCH_SEMANTIC=rag-semantic-config

# Cosmos DB
COSMOS_ENDPOINT=https://<account>.documents.azure.com:443/
COSMOS_KEY=
COSMOS_DATABASE_ID=<database>
COSMOS_CONVERSATIONS_CONTAINER=conversations
COSMOS_MESSAGES_CONTAINER=messages
COSMOS_USERS_CONTAINER=users
COSMOS_USER_AUDIT_LOGS_CONTAINER=user-audit-logs
COSMOS_ACCESS_CATALOG_CONTAINER=access-catalog
COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER=knowledge-documents

# Blob Storage (the connection string contains the account key)
AZURE_STORAGE_CONNECTION_STRING=
AZURE_STORAGE_CONTAINER_NAME=knowledge-documents

# Auth0 (domain without https://)
AUTH0_DOMAIN=<tenant>.auth0.com
AUTH0_AUDIENCE=

# Document Intelligence
DOCUMENT_INTELLIGENCE_ENDPOINT=https://<resource>.cognitiveservices.azure.com
DOCUMENT_INTELLIGENCE_KEY=

# Server secret, at least 32 characters. Changing it makes retries of earlier questions return 409.
IDEMPOTENCY_HMAC_SECRET=
```

Every variable above is required, and the app stops at startup if one is missing.

Optional variables:

| Variable | Default |
| --- | --- |
| `PORT` | `3000` |
| `CLIENT_ORIGIN` (CORS) | `http://localhost:5173` |
| `PII_MODE` | `off` |
| `LANGUAGE_ENDPOINT`, `LANGUAGE_KEY` | Required when `PII_MODE` is `detect` or `redact` |
| `DOCUMENT_INTELLIGENCE_MODEL_ID` | `prebuilt-layout` |
| `DOCUMENT_INTELLIGENCE_MAX_PAGES` | `2` |
| `DOCUMENT_INTELLIGENCE_MAX_DOCX_CHARACTERS` | `60000` |
| `DOCUMENT_POLL_INTERVAL_MS` | `10000` |
| `DOCUMENT_MAX_ATTEMPTS` | `3` |
| `DOCUMENT_STALE_TIMEOUT_MS` | `900000` |

### 3. Provision Azure resources

1. **Blob Storage:** create a private container named as in `AZURE_STORAGE_CONTAINER_NAME`.
2. **Cosmos DB:** create the database and these containers. The app checks for them at startup but does not create them.

   | Container | Partition key |
   | --- | --- |
   | conversations | `/userId` |
   | messages | `/conversationId` |
   | users | `/userId` |
   | user audit logs | `/targetUserId` |
   | knowledge documents | `/documentId` |

3. **Search index:** create it, then add the semantic configuration. The second script always names it `rag-semantic-config`, so `AZURE_SEARCH_SEMANTIC` must match.

   ```bash
   npx tsx -e "import('./src/services/searchIndexService').then((m) => m.createSearchIndex())"
   npx tsx src/tests/updateSemanticConfig.ts
   ```

4. **Access catalog:** this creates the catalog container (partition key `/type`, unique key `/labelKey`) and fills it from existing data.

   ```bash
   npm run catalog:seed              # report only
   npm run catalog:seed -- --apply
   ```

### 4. Run

```bash
npm run dev
```

The API listens on `http://localhost:3000`, and the document worker starts with it. The worker processes any pending documents it finds, which makes real Azure calls.

Then [create the first administrator](docs/user-onboarding.md#create-the-first-administrator), add business units and access groups, activate users and upload documents.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the API with reload |
| `npm test` | Run the tests (in-memory fakes, no live calls) |
| `npm run build` | Type-check and compile to `dist/` |
| `npm run eval:offline` | Offline evaluation on synthetic data |
| `npm run eval:retrieval` | Retrieval evaluation (dry run unless `-- --live`) |
| `npm run eval:retrieval:setup` | Create an evaluation index (dry run unless `-- --apply`) |
| `npm run catalog:seed` | Seed the access catalog (dry run unless `-- --apply`) |
| `npm run users:backfill` | Backfill user status (dry run unless `-- --apply`) |
| `npm run index:manage` | List, backfill or delete indexed chunks |

> **Caution:** `index:manage` takes no arguments. Its `ACTION` and `DRY_RUN` constants are edited at the top of `src/scripts/manageSearchIndex.ts`, and `DRY_RUN` is currently `false`.

Other files in `src/tests/` that don't end in `.test.ts` are standalone scripts that call real services.

See [src/evaluation/README.md](src/evaluation/README.md) for evaluation results and limitations.

## Project structure

```text
src/
├── server.ts        # Entry point: checks Cosmos, starts the API and the worker
├── app.ts           # Express middleware and routes
├── config/          # Environment variables and Azure clients
├── routes/          # Route definitions
├── controllers/     # Request handlers
├── middleware/      # Auth, admin, upload, validation, errors, logging
├── validators/      # Zod schemas
├── services/        # RAG, search, ingestion, extraction, PII, admin logic
├── repositories/    # Cosmos DB access
├── workers/         # Document processing worker
├── prompts/         # System prompts
├── interfaces/      # Shared types
├── utils/           # Authorization filter, token budget, logging and helpers
├── scripts/         # Maintenance and setup scripts
├── evaluation/      # Offline and retrieval evaluation
└── tests/           # Tests and manual scripts
```

`src/index.ts` is a leftover scratch file from the early prototype, not the entry point.

## Development notes

The project uses ES modules with `"module": "preserve"` in `tsconfig.json`, so local imports have no file extension. Run the code through `tsx`, as `npm run dev` does. `npm start` runs the compiled `dist/` output with plain `node`, which fails on those imports. To fix that, switch to `"module": "nodenext"` and add `.js` to each local import.
