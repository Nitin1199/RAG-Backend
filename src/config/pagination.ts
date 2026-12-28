// Page-size limits for GET /api/conversations.
// Cosmos DB returns at most `maxItemCount` documents per request, so this
// also bounds the RU cost and memory used by a single list call.
export const DEFAULT_CONVERSATION_PAGE_SIZE = 20;
export const MAX_CONVERSATION_PAGE_SIZE = 50;

// Continuation tokens for single-partition ORDER BY queries are a few hundred
// bytes to a couple of KB of JSON. Cap what we accept from the query string.
export const MAX_CONTINUATION_TOKEN_LENGTH = 8192;

// Page-size limits for GET /api/admin/users. Continuation tokens use the same
// length cap as above.
export const DEFAULT_PENDING_USER_PAGE_SIZE = 20;
export const MAX_PENDING_USER_PAGE_SIZE = 100;

// Page-size limits for GET /api/admin/knowledge-documents.
export const DEFAULT_DOCUMENT_PAGE_SIZE = 20;
export const MAX_DOCUMENT_PAGE_SIZE = 100;
