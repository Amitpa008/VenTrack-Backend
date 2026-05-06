const crypto = require("node:crypto");
const env = require("../config/env");
const createHttpError = require("../utils/httpError");

const ALLOWED_HEADERS = ["Authorization", "Content-Type", "X-Request-Id"];
const ALLOWED_METHODS = ["GET", "POST", "PATCH", "DELETE", "OPTIONS"];

function requestIdMiddleware(req, res, next) {
  const incomingRequestId = typeof req.get("x-request-id") === "string" ? req.get("x-request-id").trim() : "";
  const requestId = incomingRequestId || crypto.randomUUID();
  req.id = requestId;
  res.setHeader("X-Request-Id", requestId);
  next();
}

function corsMiddleware(req, res, next) {
  const origin = req.get("origin");
  res.setHeader("Vary", "Origin");

  if (!origin) {
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS.join(","));
      res.setHeader("Access-Control-Allow-Headers", ALLOWED_HEADERS.join(","));
      res.status(204).end();
      return;
    }

    next();
    return;
  }

  if (!env.FRONTEND_ORIGIN.includes(origin)) {
    next(createHttpError(403, "Origin not allowed"));
    return;
  }

  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS.join(","));
  res.setHeader("Access-Control-Allow-Headers", ALLOWED_HEADERS.join(","));

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  next();
}

function rejectHttpParameterPollution(req, res, next) {
  for (const [key, value] of Object.entries(req.query || {})) {
    if (Array.isArray(value) || (value !== null && typeof value === "object")) {
      next(createHttpError(400, `Query parameter ${key} must be a string value`));
      return;
    }
  }

  next();
}

function containsUnsafeKeys(value) {
  if (Array.isArray(value)) {
    return value.some((entry) => containsUnsafeKeys(entry));
  }

  if (!value || typeof value !== "object") {
    return false;
  }

  return Object.entries(value).some(([key, nestedValue]) => {
    if (key.startsWith("$") || key.includes(".")) {
      return true;
    }

    return containsUnsafeKeys(nestedValue);
  });
}

function noSqlInjectionGuard(req, res, next) {
  if ([req.body, req.query, req.params].some((value) => containsUnsafeKeys(value))) {
    next(createHttpError(400, "Request contains unsafe input keys"));
    return;
  }

  next();
}

module.exports = {
  requestIdMiddleware,
  corsMiddleware,
  rejectHttpParameterPollution,
  noSqlInjectionGuard
};
