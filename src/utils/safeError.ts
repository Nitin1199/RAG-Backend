import { AppError } from "./AppError";

// What may be logged about an error. Provider errors carry request and response
// bodies, and their messages can quote the user's question or the prompt, so
// this is an allowlist: fields not named here are never logged.

// Short identifiers only. Anything with spaces could be free text.
function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w.:-]{1,128}$/.test(value)
    ? value
    : undefined;
}

function category(name: string, status: number | undefined): string {
  if (/timeout/i.test(name) || status === 408) return "timeout";
  if (/connection/i.test(name)) return "connection";
  if (status === 401 || status === 403) return "authentication";
  if (status === 429) return "rate_limit";
  if (status !== undefined && status >= 500) return "upstream_server";
  if (status !== undefined && status >= 400) return "invalid_request";
  return "internal";
}

// The call sites, without the "Name: message" header. If the header cannot be
// located exactly, the whole stack is left out.
function stackFrames(stack: unknown, message: unknown): string | undefined {
  if (typeof stack !== "string" || typeof message !== "string") return;

  const start = message ? stack.indexOf(message) : 0;
  if (start < 0) return;

  return (
    stack
      .slice(start + message.length)
      .split("\n")
      .filter((line) => /^\s+at /.test(line))
      .join("\n") || undefined
  );
}

export function describeError(error: unknown) {
  const source = (error ?? {}) as Record<string, any>;

  // OpenAI SDK errors are all named "Error"; the class name tells them apart.
  const errorName =
    identifier(
      source.name && source.name !== "Error"
        ? source.name
        : source.constructor?.name,
    ) ?? "UnknownError";

  // OpenAI uses `status`, Azure SDKs `statusCode`, Cosmos a numeric `code`.
  const status: number | undefined = [
    source.statusCode,
    source.status,
    source.code,
  ].find((value) => typeof value === "number");

  const fields = {
    errorName,
    category: category(errorName, status),
    status,
    code: identifier(source.code),
    errorType: identifier(source.type),
    causeCode: identifier(source.cause?.code),
    providerRequestId: identifier(
      source.requestID ??
        source.activityId ??
        source.response?.headers?.get?.("x-ms-request-id"),
    ),
    // AppError messages are written by this application.
    message: error instanceof AppError ? error.message : undefined,
    stack: stackFrames(source.stack, source.message),
  };

  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}
