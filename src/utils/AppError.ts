export class AppError extends Error {
  public readonly statusCode: number;
  public readonly isOperational: boolean;

  // Stable, for clients to act on. Sent with the response when set.
  public readonly code: string | undefined;

  constructor(
    message: string,
    statusCode = 500,
    isOperational = true,
    code?: string,
  ) {
    super(message);

    this.name = "AppError";
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    this.code = code;

    Error.captureStackTrace(this, this.constructor);
  }
}