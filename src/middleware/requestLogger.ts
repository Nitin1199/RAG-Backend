import { randomUUID } from "crypto";
import pinoHttp from "pino-http";
import { logger } from "../utils/logger";
import { redactPath } from "../utils/redactPath";

// Accept only UUID-formatted IDs from incoming requests.
// Generate a new ID if the supplied value is invalid or missing.
function generateRequestId(req: any): string {
  const incomingId = req.headers["x-request-id"];

  if (
    typeof incomingId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(incomingId)
  ) {
    return incomingId;
  }

  return randomUUID();
}

export const requestLogger = pinoHttp({
  logger,

  genReqId: generateRequestId,

  customProps: (req) => ({
    requestId: req.id,
  }),

  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return "error";
    if (res.statusCode >= 400) return "warn";
    return "info";
  },

  customSuccessMessage: (req, res) =>
    `${req.method} ${redactPath((req as any).originalUrl ?? req.url)} completed with ${res.statusCode}`,

  customErrorMessage: (req, res, err) =>
    `${req.method} ${redactPath((req as any).originalUrl ?? req.url)} failed with ${res.statusCode}`,

  // Do not serialize request bodies, authorization headers or cookies.
  serializers: {
    req: (req) => ({
      method: req.method,
      url: redactPath(req.url),
      remoteAddress: req.remoteAddress,
    }),
    res: (res) => ({
      statusCode: res.statusCode,
    }),
  },
});