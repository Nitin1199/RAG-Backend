
import type {
  Request,
  Response,
  NextFunction,
} from "express";

import type { ZodType } from "zod";

// Shape the schema must produce: the parsed parts of the request.
interface ValidatedRequest {
  body?: unknown;
  params?: Request["params"];
}

export function validateRequest(schema: ZodType<ValidatedRequest>) {
  return (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const result = schema.safeParse({
      // Express 5 leaves req.body undefined when no body was parsed
      // (GET/DELETE), so default to {} for `z.object({})` body schemas.
      body: req.body ?? {},
      params: req.params,
      query: req.query,
    });

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: "Request validation failed.",
        errors: result.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      });
    }

    req.body = result.data.body ?? req.body;
    req.params = result.data.params ?? req.params;
    next();
  };
}
