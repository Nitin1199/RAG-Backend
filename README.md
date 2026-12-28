# Azure Foundry Chatbot

A Retrieval-Augmented Generation (RAG) chatbot built with TypeScript and Node.js. It answers questions about your own documents. When you ask a question, it finds the most relevant parts of your documents in Azure AI Search and passes them to the **Phi-4-mini-instruct** model on Azure AI Foundry, which writes the answer from that content.

> **Status:** work in progress. The basic RAG pipeline works end to end for plain-text documents: chunking, embeddings, vector search and answer generation. The next phase adds [hybrid search and metadata filtering](#hybrid-search-and-metadata-filtering), so answers come only from documents the user is allowed to see. See [Project status](#project-status).

## How it works

The system has two pipelines. **Ingestion** runs when documents are added or updated. **Question answering** runs for every question a user asks.

```mermaid
flowchart TD
    subgraph A["A. Document ingestion (when documents are added or updated)"]
        A1["Source documents<br/>PDF, DOCX, TXT, etc."] --> A2["Text extraction and cleaning"]
        A2 --> A3["Chunking<br/>smaller, overlapping sections"]
        A3 --> A4["Embedding model<br/>chunk → vector"]
        A4 --> A5[("Azure AI Search<br/>chunk text + metadata + vectors")]
    end

    subgraph B["B. Question answering (for each user question)"]
        B1["User question"] --> B2["Same embedding model<br/>question → vector"]
        B2 --> B3["Azure AI Search<br/>find the most relevant chunks"]
        B3 --> B4["Phi-4-mini-instruct<br/>answer using retrieved context"]
        B4 --> B5["Answer + sources"]
    end

    A5 -. searched by .-> B3
```

### A. Document ingestion

| Step | What happens | Code |
| --- | --- | --- |
| 1. Source documents | Input files. Only plain text (`.txt`) is supported so far; PDF and DOCX are planned. | `sample-data/` |
| 2. Text extraction and cleaning | Readable text is pulled out of each document and extra whitespace is removed. | `chunkingService.ts` |
| 3. Chunking | Long documents are split into sections of about 1,000 characters. Each section overlaps the next by 150 characters, so text that spans a boundary isn't lost. Splits happen at word boundaries. | `chunkingService.ts` |
| 4. Embedding model | Each chunk is turned into a vector (a list of 1,536 numbers that represents its meaning) by **text-embedding-3-small**. | `embeddingService.ts` |
| 5. Azure AI Search | The chunk text, its metadata (document ID and title) and its vector are uploaded to the search index. | `documentIngestionService.ts` |

### B. Question answering

| Step | What happens | Code |
| --- | --- | --- |
| 1. User question | The user asks a question in plain language. | `index.ts` |
| 2. Same embedding model | The question is turned into a vector with the **same** model used during ingestion, so question and chunk vectors can be compared. | `embeddingService.ts` |
| 3. Azure AI Search | A vector search returns the 3 chunks closest in meaning to the question. | `vectorSearchService.ts` |
| 4. Phi-4-mini-instruct | The model gets the question plus the retrieved chunks. It is told to answer only from that context and to say so when the context isn't enough. | `ragService.ts`, `llmService.ts` |

The answer is returned along with its sources (title, document ID and search score for each chunk used).

## Hybrid search and metadata filtering

> **Status:** planned, not built yet. The search today is vector-only and has no access control.

Vector search alone is good at finding text with a similar *meaning*, but it can miss exact terms such as a department name, a product code or a policy title. It also returns any matching chunk, whoever is asking. The next phase changes step B3 to fix both:

- **Hybrid search** runs a keyword search and a vector search in the same request, and combines the two result lists.
- **Metadata filtering** limits both searches to documents the user is authorized to access, *before* anything reaches the model.

```mermaid
flowchart TD
    Q["User question<br/>e.g. &quot;What is the leave policy for Finance?&quot;"]
    Q --> E["Generate query embedding<br/>text-embedding-3-small (1,536 dimensions)"]

    subgraph S["Azure AI Search (one request)"]
        F{{"Metadata filter<br/>only documents this user may access"}}
        K["Keyword search<br/>matches terms such as &quot;Finance&quot; and &quot;leave policy&quot;"]
        V["Vector search<br/>finds semantically similar content"]
        F --> K
        F --> V
        K --> M["Merge and rank results"]
        V --> M
    end

    Q -- question text --> K
    E -- question vector --> V
    M --> R["Relevant, authorized chunks"]
    R --> P["Phi-4-mini-instruct<br/>answer using retrieved context"]
```

| Step | What happens |
| --- | --- |
| 1. User question | Example: *"What is the leave policy for Finance?"* |
| 2. Generate query embedding | The question is turned into a vector with **text-embedding-3-small** (1,536 dimensions), the same model used at ingestion. |
| 3a. Keyword search | Azure AI Search matches the words in the question, such as "Finance" and "leave policy", against the chunk text. |
| 3b. Vector search | Azure AI Search finds chunks whose meaning is close to the question, even when they use different words. |
| 3c. Metadata filter | Both searches only look at chunks the user is authorized to access, for example chunks tagged with the user's department or groups. |
| 4. Relevant, authorized chunks | Azure AI Search merges the keyword and vector results into one ranked list (using Reciprocal Rank Fusion), and the top chunks are passed to Phi-4-mini-instruct. |

### What needs to change in the code

1. **Index schema** (`searchIndexService.ts`): add filterable metadata fields to each chunk. Example: `department` (`Edm.String`) and `allowedGroups` (`Collection(Edm.String)`). Changing the fields means recreating the index and ingesting the documents again.
2. **Ingestion** (`documentIngestionService.ts`, `chunkingService.ts`): accept this metadata for each document and copy it onto every chunk.
3. **Search** (`vectorSearchService.ts`): send the question text as the search text instead of `"*"`, so the keyword search runs alongside the vector query. Add a `filter` built from the current user's groups, for example:

   ```ts
   filter: "allowedGroups/any(g: search.in(g, 'finance,all-employees'))"
   ```

4. **RAG service** (`ragService.ts`): take the current user's identity as input and pass it down to the search.

> **Security note:** the filter must be built on the server from the signed-in user's identity, never from the question or from values the client sends. Otherwise a user could ask for documents they shouldn't see.

## Tech stack

- **Language:** TypeScript, run as ES modules on Node.js
- **Chat model:** Phi-4-mini-instruct, deployed on Azure AI Foundry
- **Embedding model:** text-embedding-3-small (1,536 dimensions), deployed on Azure AI Foundry
- **Model client:** [`openai`](https://www.npmjs.com/package/openai) SDK, pointed at the Foundry `/openai/v1/` endpoint
- **Search and vector store:** Azure AI Search, through [`@azure/search-documents`](https://www.npmjs.com/package/@azure/search-documents) (HNSW index, cosine similarity)
- **Configuration:** [`dotenv`](https://www.npmjs.com/package/dotenv)
- **Dev runner:** [`tsx`](https://www.npmjs.com/package/tsx)

## Prerequisites

- Node.js 22 or later
- An Azure AI Foundry resource with two deployments:
  - **Phi-4-mini-instruct** (chat)
  - **text-embedding-3-small** (embeddings)
- An Azure AI Search service and its admin key
- An Azure Storage account with a private Blob container named `knowledge-documents`

## Getting started

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create a `.env` file in the project root:

   ```env
   FOUNDRY_ENDPOINT=https://<your-resource>.services.ai.azure.com
   FOUNDRY_API_KEY=<your-api-key>
   FOUNDRY_DEPLOYMENT=<your-phi-4-mini-instruct-deployment-name>
   FOUNDRY_EMBEDDING_DEPLOYMENT=<your-text-embedding-3-small-deployment-name>

   AZURE_SEARCH_ENDPOINT=https://<your-search-service>.search.windows.net
   AZURE_SEARCH_ADMIN_KEY=<your-search-admin-key>
   AZURE_SEARCH_INDEX=<your-index-name>

   COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER=knowledge-documents

   AZURE_STORAGE_CONNECTION_STRING=<your-storage-connection-string>
   AZURE_STORAGE_CONTAINER_NAME=knowledge-documents
   ```

   | Variable | Description |
   | --- | --- |
   | `FOUNDRY_ENDPOINT` | Base URL of your Foundry resource. Don't include `/openai/v1`, the app adds it. |
   | `FOUNDRY_API_KEY` | API key for the Foundry resource. |
   | `FOUNDRY_DEPLOYMENT` | Deployment name of the chat model (Phi-4-mini-instruct). |
   | `FOUNDRY_EMBEDDING_DEPLOYMENT` | Deployment name of the embedding model (text-embedding-3-small). |
   | `AZURE_SEARCH_ENDPOINT` | URL of your Azure AI Search service. |
   | `AZURE_SEARCH_ADMIN_KEY` | Admin key for the search service. It's needed to create the index and upload documents. |
   | `AZURE_SEARCH_INDEX` | Name of the index. It is created for you in the next step. |
   | `COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER` | Name of the Cosmos DB container for knowledge documents (partition key `/documentId`). Create it before starting the API. |
   | `AZURE_STORAGE_CONNECTION_STRING` | Connection string of the Storage account. It contains the account key, so treat it as a secret. |
   | `AZURE_STORAGE_CONTAINER_NAME` | Name of the private Blob container for uploaded documents (`knowledge-documents`). The app does not create it. |

   The app stops with `Missing environment variable: <NAME>` if any of these is missing. `.env` is listed in `.gitignore`, so your keys stay out of git.

3. Run the pipeline. For now, `src/index.ts` holds one `main()` function per step, and all but the last are commented out. Uncomment the one you want, comment out the others, then run:

   ```bash
   npm run dev
   ```

   Run the steps in this order:

   1. **Create the search index:** calls `createSearchIndex()`. Run this once, and again whenever the index fields change.
   2. **Ingest a document:** reads `sample-data/azure-ai-search.txt`, chunks it, creates the embeddings and uploads them with `ingestDocument()`.
   3. **Ask a question:** calls `askQuestion()` and prints the answer, its sources, the token usage and the model name. This is the step that's active by default.

## Project structure

```text
sample-data/
└── azure-ai-search.txt              # Sample document for ingestion
src/
├── index.ts                         # Entry point: one main() per pipeline step
├── config/
│   └── env.ts                       # Loads and checks environment variables
└── services/
    ├── searchIndexService.ts        # Creates the Azure AI Search index (fields + vector config)
    ├── chunkingService.ts           # Cleans text and splits it into overlapping chunks
    ├── embeddingService.ts          # Turns text into a 1,536-number vector
    ├── documentIngestionService.ts  # Chunks a document, embeds each chunk and uploads it
    ├── vectorSearchService.ts       # Embeds the question and runs the vector search
    ├── llmService.ts                # Asks Phi-4-mini-instruct to answer from the context
    └── ragService.ts                # Ties it together: search → build context → answer
```

## Project status

**Ingestion**
- [x] Plain-text (`.txt`) documents
- [ ] Text extraction from PDF and DOCX
- [x] Chunking with overlap
- [x] Embedding generation (text-embedding-3-small)
- [x] Azure AI Search index setup and upload

**Question answering**
- [x] Vector search for relevant chunks
- [x] Answer generation with Phi-4-mini-instruct, with sources
- [ ] Hybrid search (keyword + vector)
- [ ] Metadata on chunks (department, allowed groups)
- [ ] Filtering results by what the user is authorized to access

## Development notes

This project uses ES modules (`"type": "module"` in `package.json`) with `"module": "preserve"` and `"moduleResolution": "bundler"` in `tsconfig.json`. That lets imports of the project's own files leave out the file extension:

```ts
import { config } from "../config/env";
```

The catch is that the code must always be run through `tsx` (as `npm run dev` does) or a bundler. If you compile with `tsc` and run the output with plain `node`, those imports will fail, because Node requires the extension. To do that, switch back to `"module": "nodenext"` and add `.js` to each such import.
