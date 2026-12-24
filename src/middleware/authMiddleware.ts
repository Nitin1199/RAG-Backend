
import type { Request, Response, NextFunction } from "express";
import {
  createRemoteJWKSet,
  jwtVerify,
  errors,
  type JWTPayload,
} from "jose";

import { config } from "../config/env";
import { resolveUserContext } from "../services/userContextService";
import type { AuthenticatedUser } from "../interfaces/userContext";

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

const issuer = `https://${config.authDomain}/`;

const jwks = createRemoteJWKSet(
  new URL(".well-known/jwks.json", issuer),
);

// Auth0 puts custom claims on access tokens only under a namespace, so both
// the standard claim and `<audience>/<claim>` are read.
function readClaim(payload: JWTPayload, claim: string): unknown {
  return payload[claim] ?? payload[`${config.authAudience}/${claim}`];
}

function readVerifiedIdentity(payload: JWTPayload) {
  const email = readClaim(payload, "email");
  const name = readClaim(payload, "name");

  return {
    email:
      typeof email === "string" &&
      readClaim(payload, "email_verified") === true
        ? email
        : "",
    name: typeof name === "string" ? name : "",
  };
}

export async function auth0Middleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const authorization = req.headers.authorization;

  if (!authorization?.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Missing or invalid authorization header",
    });
  }

  const token = authorization.slice("Bearer ".length).trim();

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Access token is required",
    });
  }

  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience: config.authAudience,
      algorithms: ["RS256"],
    });

    if (!payload.sub) {
      return res.status(401).json({
        success: false,
        message: "Invalid token: subject is missing",
      });
    }

    const permissions = Array.isArray(payload.permissions)
      ? payload.permissions
      : [];

    if (!permissions.includes("access:rag")) {
      return res.status(403).json({
        success: false,
        message: "Insufficient permissions",
      });
    }

    const userContext = await resolveUserContext(
      payload.sub,
      readVerifiedIdentity(payload),
    );

    if (!userContext) {
      return res.status(403).json({
        success: false,
        message: "User is not provisioned for this application",
      });
    }

    req.user = userContext;

    next();
  } catch(error) {
    // JWKS infrastructure failures should not be reported as
    // invalid user credentials.
    if (
      error instanceof errors.JWKSTimeout ||
      error instanceof errors.JWKSInvalid
    ) {
      return next(error);
    }

    // Known JOSE validation failures indicate an invalid token.
    if (error instanceof errors.JOSEError) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired access token",
      });
    }

    // Unexpected errors, including network/fetch failures,
    // should reach centralized error handling.
    return next(error);
  }
}
