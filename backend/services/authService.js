const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const env = require("../config/env");
const { RefreshSession } = require("../models");
const {
  ACCESS_TOKEN_COOKIE_NAME,
  ACCESS_TOKEN_ALGORITHM,
  ACCESS_TOKEN_ALLOWED_ALGORITHMS,
  ACCESS_TOKEN_PASSWORD_COST
} = require("../constants/auth");

function createAccessTokenPayload(user, sessionId) {
  return {
    userId: user._id.toString(),
    orgId: user.orgId.toString(),
    role: user.role,
    vendorId: user.vendorId ? user.vendorId.toString() : null,
    sessionId: sessionId ? sessionId.toString() : undefined
  };
}

function signAccessToken(user, sessionId) {
  return jwt.sign(createAccessTokenPayload(user, sessionId), env.JWT_PRIVATE_KEY, {
    algorithm: ACCESS_TOKEN_ALGORITHM,
    expiresIn: env.ACCESS_TOKEN_EXPIRES_IN
  });
}

function verifyAccessToken(token) {
  return jwt.verify(token, env.JWT_PUBLIC_KEY, {
    algorithms: ACCESS_TOKEN_ALLOWED_ALGORITHMS
  });
}

function generateOpaqueRefreshToken(sessionId) {
  const randomPart = crypto.randomBytes(48).toString("base64url");
  return `${sessionId.toString()}.${randomPart}`;
}

function generateOneTimeToken() {
  return crypto.randomBytes(48).toString("base64url");
}

async function hashSecret(secret) {
  return bcrypt.hash(secret, ACCESS_TOKEN_PASSWORD_COST);
}

async function verifySecret(secret, hash) {
  return bcrypt.compare(secret, hash);
}

function buildSessionFingerprint(req) {
  const userAgent = req.get("user-agent") || "unknown";
  const ipAddress = req.ip || req.socket?.remoteAddress || "unknown";
  const deviceId = crypto.createHash("sha256").update(`${userAgent}|${ipAddress}`).digest("hex");

  return {
    deviceId,
    userAgent,
    ipAddress
  };
}

function getRefreshTokenCookieOptions() {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === "production" ? true : env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE.toLowerCase(),
    path: "/api/v1/auth"
  };
}

function clearRefreshTokenCookie(res) {
  res.clearCookie(ACCESS_TOKEN_COOKIE_NAME, getRefreshTokenCookieOptions());
}

function setRefreshTokenCookie(res, token) {
  const cookieOptions = {
    ...getRefreshTokenCookieOptions(),
    maxAge: env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000
  };

  res.cookie(ACCESS_TOKEN_COOKIE_NAME, token, cookieOptions);
}

async function createRefreshSession(user, req) {
  const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);
  const fingerprint = buildSessionFingerprint(req);
  const session = new RefreshSession({
    userId: user._id,
    orgId: user.orgId,
    expiresAt,
    ...fingerprint
  });

  const rawRefreshToken = generateOpaqueRefreshToken(session._id);
  session.tokenHash = await hashSecret(rawRefreshToken);
  await session.save();

  return {
    session,
    rawRefreshToken
  };
}

async function findSessionForToken(rawToken) {
  if (typeof rawToken !== "string" || !rawToken.includes(".")) {
    return null;
  }

  const [sessionId] = rawToken.split(".");

  if (!sessionId) {
    return null;
  }

  const session = await RefreshSession.findById(sessionId).select("+tokenHash");
  if (!session) {
    return null;
  }

  const matches = await verifySecret(rawToken, session.tokenHash);
  if (!matches) {
    return null;
  }

  return session;
}

async function revokeSession(session, reason = {}) {
  session.revokedAt = reason.revokedAt || new Date();
  if (reason.rotatedAt) {
    session.rotatedAt = reason.rotatedAt;
  }
  await session.save();
}

async function revokeAllUserSessions(userId) {
  await RefreshSession.updateMany(
    {
      userId,
      revokedAt: null
    },
    {
      $set: {
        revokedAt: new Date()
      }
    }
  );
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  generateOneTimeToken,
  hashSecret,
  verifySecret,
  getRefreshTokenCookieOptions,
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
  createRefreshSession,
  findSessionForToken,
  revokeSession,
  revokeAllUserSessions
};
