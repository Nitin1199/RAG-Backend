import type {
  Request,
  Response,
  NextFunction,
  RequestHandler,
} from "express";
import type { ParamsDictionary } from "express-serve-static-core";

type AsyncController<P> = (
  req: Request<P>,
  res: Response,
  next: NextFunction,
) => Promise<unknown>;

// Generic over route params so controllers can declare e.g. Request<{ id: string }>.
export function asyncHandler<P = ParamsDictionary>(
  fn: AsyncController<P>,
): RequestHandler<P> {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}