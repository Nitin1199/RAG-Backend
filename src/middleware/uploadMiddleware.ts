// Reads a single-file multipart upload into memory. Nothing is written to disk.
import type { NextFunction, Request, Response } from "express";
import multer, { MulterError } from "multer";

import { AppError } from "../utils/AppError";
import { MAX_DOCUMENT_BYTES } from "../validators/documentFileValidator";

const TEXT_FIELDS = 5;

const parseUpload = multer({
  storage: multer.memoryStorage(),
  // Without this, non-ASCII file names are read as Latin-1.
  defParamCharset: "utf8",
  limits: {
    fileSize: MAX_DOCUMENT_BYTES,
    files: 1,
    fields: TEXT_FIELDS,
    parts: TEXT_FIELDS + 1,
    fieldSize: 16 * 1024,
    // Field names such as `a[b]` would build nested objects.
    fieldNestingDepth: 0,
  },
}).single("file");

// Messages are our own: parser errors can quote the request.
function uploadError(error: unknown): AppError {
  if (!(error instanceof MulterError)) {
    return new AppError("Malformed multipart request.", 400);
  }

  switch (error.code) {
    case "LIMIT_FILE_SIZE":
      return new AppError("The file is larger than 1 MB.", 413);
    case "LIMIT_FIELD_VALUE":
      return new AppError("A form field is too large.", 413);
    case "LIMIT_UNEXPECTED_FILE":
    case "LIMIT_FILE_COUNT":
      return new AppError("Send exactly one file, in the `file` field.", 400);
    default:
      return new AppError("Invalid multipart request.", 400);
  }
}

export function documentUploadMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  // Multer passes other content types through untouched.
  if (!req.is("multipart/form-data")) {
    return next(new AppError("Send the request as multipart/form-data.", 400));
  }

  parseUpload(req, res, (error: unknown) =>
    error ? next(uploadError(error)) : next(),
  );
}
