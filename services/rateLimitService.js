const env = require("../config/env");
const createHttpError = require("../utils/httpError");

const DEFAULT_LIMITS = Object.freeze({
  auth_login: { max: 5, windowMs: 15 * 60 * 1000 },
  auth_forgot_password: { max: 5, windowMs: 15 * 60 * 1000 },
  auth_reset_password: { max: 5, windowMs: 15 * 60 * 1000 },
  auth_mfa_verify: { max: 5, windowMs: 10 * 60 * 1000 },
  documents_upload: { max: 20, windowMs: 15 * 60 * 1000 }
});

const rateLimitBuckets = new Map();

function getBucketKey(req, routeKey) {
  const ipAddress = req.ip || req.socket?.remoteAddress || "unknown";
  return `${routeKey}:${ipAddress}`;
}

function clearExpiredEntries(now = Date.now()) {
  for (const [key, entry] of rateLimitBuckets.entries()) {
    if (entry.resetAt <= now) {
      rateLimitBuckets.delete(key);
    }
  }
}

function recordAttempt(req, routeKey) {
  const now = Date.now();
  clearExpiredEntries(now);

  const config = DEFAULT_LIMITS[routeKey];
  const bucketKey = getBucketKey(req, routeKey);
  const existing = rateLimitBuckets.get(bucketKey);

  if (!existing || existing.resetAt <= now) {
    const nextEntry = {
      count: 1,
      resetAt: now + config.windowMs
    };
    rateLimitBuckets.set(bucketKey, nextEntry);
    return nextEntry;
  }

  existing.count += 1;
  return existing;
}

function createRateLimitMiddleware(routeKey) {
  return (req, res, next) => {
    if (!env.RATE_LIMIT_ENABLED) {
      next();
      return;
    }

    const config = DEFAULT_LIMITS[routeKey];
    if (!config) {
      next();
      return;
    }

    const entry = recordAttempt(req, routeKey);
    const remaining = Math.max(config.max - entry.count, 0);
    const retryAfterSeconds = Math.max(Math.ceil((entry.resetAt - Date.now()) / 1000), 1);

    res.setHeader("X-RateLimit-Limit", String(config.max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > config.max) {
      res.setHeader("Retry-After", String(retryAfterSeconds));
      next(createHttpError(429, "Too many requests, please try again later"));
      return;
    }

    next();
  };
}

function resetRateLimitStore() {
  rateLimitBuckets.clear();
}

module.exports = {
  createRateLimitMiddleware,
  resetRateLimitStore
};
