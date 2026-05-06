const bcrypt = require("bcryptjs");
const { User, RefreshSession } = require("../models");
const env = require("../config/env");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const {
  ACCESS_TOKEN_COOKIE_NAME,
  ACCESS_TOKEN_MIN_PASSWORD_LENGTH,
  ACCESS_TOKEN_PASSWORD_COST,
  GENERIC_LOGIN_ERROR_MESSAGE,
  LOGIN_LOCK_MINUTES,
  LOGIN_LOCK_THRESHOLD
} = require("../constants/auth");
const {
  signAccessToken,
  generateOneTimeToken,
  hashSecret,
  verifySecret,
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
  createRefreshSession,
  findSessionForToken,
  revokeSession,
  revokeAllUserSessions
} = require("../services/authService");
const { createAuditLog } = require("../services/auditService");
const {
  generateManualSecret,
  buildOtpAuthUrl,
  verifyTotpCode,
  encryptSecret,
  decryptSecret,
  roleRequiresMfa,
  signMfaTempToken,
  verifyMfaTempToken
} = require("../services/mfaService");
const { Joi, validatePayload } = require("../utils/validators");

const forgotPasswordSchema = Joi.object({
  email: Joi.string().trim().email().required()
}).unknown(false);

const tokenPasswordSchema = Joi.object({
  token: Joi.string().trim().min(20).max(500).required(),
  newPassword: Joi.string().min(ACCESS_TOKEN_MIN_PASSWORD_LENGTH).max(128).required()
}).unknown(false);

const mfaCodeSchema = Joi.object({
  code: Joi.string().pattern(/^\d{6}$/).required()
}).unknown(false);

const mfaVerifySchema = Joi.object({
  tempToken: Joi.string().trim().min(20).max(2000).required(),
  code: Joi.string().pattern(/^\d{6}$/).required()
}).unknown(false);

const mfaDisableSchema = Joi.object({
  currentPassword: Joi.string().required(),
  code: Joi.string().pattern(/^\d{6}$/).required()
}).unknown(false);

const emptyPayloadSchema = Joi.object({}).unknown(false);

const genericPasswordResetMessage = "If an account exists for that email, password reset instructions have been generated.";

function sanitizeUser(user) {
  return user.toJSON();
}

function isStrongPassword(password) {
  return (
    typeof password === "string" &&
    password.length >= ACCESS_TOKEN_MIN_PASSWORD_LENGTH &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password) &&
    /[0-9]/.test(password) &&
    /[^A-Za-z0-9]/.test(password)
  );
}

function assertStrongPassword(password) {
  if (!isStrongPassword(password)) {
    throw createHttpError(
      400,
      `Password must be at least ${ACCESS_TOKEN_MIN_PASSWORD_LENGTH} characters and include uppercase, lowercase, number, and symbol`
    );
  }
}

function maybeExposeRawToken(rawToken) {
  if (env.NODE_ENV === "production") {
    return null;
  }

  return rawToken;
}

async function saveOneTimeTokenForUser(user) {
  const rawToken = generateOneTimeToken();
  user.passwordResetToken = await hashSecret(rawToken);
  user.passwordResetExpiry = new Date(Date.now() + 60 * 60 * 1000);
  await user.save();
  return rawToken;
}

async function findUserByOneTimeToken(rawToken) {
  if (typeof rawToken !== "string" || rawToken.trim() === "") {
    return null;
  }

  const users = await User.find({
    passwordResetToken: { $ne: null },
    passwordResetExpiry: { $ne: null }
  }).select("+passwordResetToken");

  for (const user of users) {
    if (!user.passwordResetToken) {
      continue;
    }

    const matches = await verifySecret(rawToken, user.passwordResetToken);
    if (matches) {
      return user;
    }
  }

  return null;
}

async function completePasswordSet(user, newPassword) {
  assertStrongPassword(newPassword);
  user.passwordHash = await bcrypt.hash(newPassword, ACCESS_TOKEN_PASSWORD_COST);
  user.passwordResetToken = null;
  user.passwordResetExpiry = null;
  user.failedLoginCount = 0;
  user.lockedUntil = null;
  await user.save();
  await revokeAllUserSessions(user._id);
}

function buildForgotPasswordResponse(rawToken) {
  const token = maybeExposeRawToken(rawToken);
  return {
    success: true,
    data: token ? { token } : null,
    message: genericPasswordResetMessage
  };
}

async function incrementFailedLogins(user) {
  user.failedLoginCount += 1;

  if (user.failedLoginCount >= LOGIN_LOCK_THRESHOLD) {
    user.lockedUntil = new Date(Date.now() + LOGIN_LOCK_MINUTES * 60 * 1000);
  }

  await user.save();
}

function isUserLocked(user) {
  return user.lockedUntil instanceof Date && user.lockedUntil.getTime() > Date.now();
}

function getRefreshCookie(req) {
  return req.cookies?.[ACCESS_TOKEN_COOKIE_NAME] || null;
}

async function handleRefreshReuse(rawToken, session) {
  if (session && session.userId) {
    await revokeAllUserSessions(session.userId);
  }
}

async function loadUserWithPasswordAndMfa(userId) {
  return User.findById(userId).select("+passwordHash +mfaSecret");
}

const login = asyncHandler(async (req, res) => {
  const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";

  if (!email || !password) {
    throw createHttpError(401, GENERIC_LOGIN_ERROR_MESSAGE);
  }

  const user = await User.findOne({ email }).select("+passwordHash +mfaSecret");

  if (!user || !user.isActive) {
    throw createHttpError(401, GENERIC_LOGIN_ERROR_MESSAGE);
  }

  if (isUserLocked(user)) {
    throw createHttpError(401, GENERIC_LOGIN_ERROR_MESSAGE);
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    await incrementFailedLogins(user);
    throw createHttpError(401, GENERIC_LOGIN_ERROR_MESSAGE);
  }

  const mfaSetupRequired = roleRequiresMfa(user.role) && !user.mfaEnabled;
  const mfaSetupRecommended = mfaSetupRequired && !env.MFA_ENFORCE_REQUIRED_ROLES;
  if (mfaSetupRequired && env.MFA_ENFORCE_REQUIRED_ROLES) {
    user.failedLoginCount = 0;
    user.lockedUntil = null;
    await user.save();

    res.status(200).json({
      success: true,
      data: {
        mfaSetupRequired: true
      },
      message: "MFA setup is required before login can continue"
    });
    return;
  }

  if (user.mfaEnabled) {
    const tempToken = signMfaTempToken(user);
    user.failedLoginCount = 0;
    user.lockedUntil = null;
    await user.save();

    res.status(200).json({
      success: true,
      data: {
        mfaRequired: true,
        tempToken
      },
      message: "MFA verification required"
    });
    return;
  }

  user.failedLoginCount = 0;
  user.lockedUntil = null;
  user.lastLogin = new Date();
  await user.save();

  const { session, rawRefreshToken } = await createRefreshSession(user, req);
  const accessToken = signAccessToken(user, session._id);

  setRefreshTokenCookie(res, rawRefreshToken);

  res.status(200).json({
    success: true,
    data: {
      accessToken,
      user: sanitizeUser(user),
      mfaSetupRecommended
    },
    message: "Login successful"
  });
});

const refresh = asyncHandler(async (req, res) => {
  const rawRefreshToken = getRefreshCookie(req);
  if (!rawRefreshToken) {
    throw createHttpError(401, "Refresh token missing");
  }

  const session = await findSessionForToken(rawRefreshToken);
  if (!session) {
    clearRefreshTokenCookie(res);
    throw createHttpError(401, "Invalid refresh token");
  }

  if (session.revokedAt) {
    await handleRefreshReuse(rawRefreshToken, session);
    clearRefreshTokenCookie(res);
    throw createHttpError(401, "Refresh token has been revoked");
  }

  if (session.expiresAt.getTime() <= Date.now()) {
    await revokeSession(session);
    clearRefreshTokenCookie(res);
    throw createHttpError(401, "Refresh token expired");
  }

  const user = await User.findById(session.userId);
  if (!user || !user.isActive) {
    await revokeSession(session);
    clearRefreshTokenCookie(res);
    throw createHttpError(401, "Authentication required");
  }

  await revokeSession(session, { rotatedAt: new Date() });

  const { session: nextSession, rawRefreshToken: nextRawRefreshToken } = await createRefreshSession(user, req);
  const accessToken = signAccessToken(user, nextSession._id);

  setRefreshTokenCookie(res, nextRawRefreshToken);

  res.status(200).json({
    success: true,
    data: {
      accessToken
    },
    message: "Token refreshed"
  });
});

const logout = asyncHandler(async (req, res) => {
  const rawRefreshToken = getRefreshCookie(req);
  if (rawRefreshToken) {
    const session = await findSessionForToken(rawRefreshToken);
    if (session && !session.revokedAt && session.userId.toString() === req.user._id.toString()) {
      await revokeSession(session);
    }
  }

  clearRefreshTokenCookie(res);

  res.status(200).json({
    success: true,
    data: null,
    message: "Logged out successfully"
  });
});

const logoutAll = asyncHandler(async (req, res) => {
  await revokeAllUserSessions(req.user._id);
  clearRefreshTokenCookie(res);

  res.status(200).json({
    success: true,
    data: null,
    message: "Logged out from all sessions"
  });
});

const listSessions = asyncHandler(async (req, res) => {
  const sessions = await RefreshSession.find({
    userId: req.user._id,
    revokedAt: null,
    expiresAt: { $gt: new Date() }
  }).sort({ createdAt: -1 });

  res.status(200).json({
    success: true,
    data: {
      sessions: sessions.map((session) => session.toJSON())
    },
    message: "Active sessions fetched"
  });
});

const revokeSpecificSession = asyncHandler(async (req, res) => {
  const session = await RefreshSession.findOne({
    _id: req.params.sessionId,
    userId: req.user._id
  }).select("+tokenHash");

  if (!session) {
    throw createHttpError(404, "Session not found");
  }

  if (!session.revokedAt) {
    await revokeSession(session);
  }

  const rawRefreshToken = getRefreshCookie(req);
  if (rawRefreshToken && session.tokenHash && await bcrypt.compare(rawRefreshToken, session.tokenHash)) {
    clearRefreshTokenCookie(res);
  }

  res.status(200).json({
    success: true,
    data: null,
    message: "Session revoked"
  });
});

const changePassword = asyncHandler(async (req, res) => {
  const currentPassword = typeof req.body.currentPassword === "string" ? req.body.currentPassword : "";
  const newPassword = typeof req.body.newPassword === "string" ? req.body.newPassword : "";

  if (!currentPassword || !newPassword) {
    throw createHttpError(400, "Current password and new password are required");
  }

  assertStrongPassword(newPassword);

  const user = await User.findById(req.user._id).select("+passwordHash");
  if (!user) {
    throw createHttpError(401, "Authentication required");
  }

  const passwordMatches = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!passwordMatches) {
    throw createHttpError(400, "Current password is incorrect");
  }

  user.passwordHash = await bcrypt.hash(newPassword, ACCESS_TOKEN_PASSWORD_COST);
  user.failedLoginCount = 0;
  user.lockedUntil = null;
  await user.save();

  await revokeAllUserSessions(user._id);
  clearRefreshTokenCookie(res);

  res.status(200).json({
    success: true,
    data: null,
    message: "Password changed successfully"
  });
});

const startMfaSetup = asyncHandler(async (req, res) => {
  validatePayload(emptyPayloadSchema, req.body || {});
  const user = await User.findById(req.user._id).select("+mfaSecret");
  if (!user) {
    throw createHttpError(401, "Authentication required");
  }

  const manualSecret = generateManualSecret();
  user.mfaSecret = encryptSecret(manualSecret);
  user.mfaEnabled = false;
  await user.save();

  await createAuditLog({
    req,
    action: "MFA_SETUP_STARTED",
    entityType: "User",
    entityId: user._id,
    before: null,
    after: {
      email: user.email
    }
  });

  res.status(200).json({
    success: true,
    data: {
      otpauthUrl: buildOtpAuthUrl({
        accountName: user.email,
        secret: manualSecret
      }),
      manualSecret
    },
    message: "MFA setup started"
  });
});

const verifyMfaSetup = asyncHandler(async (req, res) => {
  const payload = validatePayload(mfaCodeSchema, req.body || {});
  const user = await User.findById(req.user._id).select("+mfaSecret");
  if (!user || !user.mfaSecret) {
    throw createHttpError(400, "MFA setup is not initialized");
  }

  const decryptedSecret = decryptSecret(user.mfaSecret);
  if (!verifyTotpCode(decryptedSecret, payload.code)) {
    throw createHttpError(400, "Invalid MFA code");
  }

  user.mfaEnabled = true;
  await user.save();

  await createAuditLog({
    req,
    action: "MFA_SETUP_VERIFIED",
    entityType: "User",
    entityId: user._id,
    before: null,
    after: {
      email: user.email,
      mfaEnabled: true
    }
  });

  res.status(200).json({
    success: true,
    data: null,
    message: "MFA setup verified"
  });
});

const verifyMfaLogin = asyncHandler(async (req, res) => {
  const payload = validatePayload(mfaVerifySchema, req.body || {});

  let tempPayload;
  try {
    tempPayload = verifyMfaTempToken(payload.tempToken);
  } catch (error) {
    throw createHttpError(401, "Invalid MFA verification");
  }

  const user = await User.findById(tempPayload.userId).select("+mfaSecret");
  if (!user || !user.isActive || !user.mfaEnabled || !user.mfaSecret) {
    throw createHttpError(401, "Invalid MFA verification");
  }

  const decryptedSecret = decryptSecret(user.mfaSecret);
  if (!verifyTotpCode(decryptedSecret, payload.code)) {
    throw createHttpError(401, "Invalid MFA verification");
  }

  user.lastLogin = new Date();
  user.failedLoginCount = 0;
  user.lockedUntil = null;
  await user.save();

  const { session, rawRefreshToken } = await createRefreshSession(user, req);
  const accessToken = signAccessToken(user, session._id);
  setRefreshTokenCookie(res, rawRefreshToken);

  await createAuditLog({
    req: {
      ...req,
      user: {
        _id: user._id,
        orgId: user.orgId,
        role: user.role
      }
    },
    action: "MFA_LOGIN_VERIFIED",
    entityType: "User",
    entityId: user._id,
    before: null,
    after: {
      email: user.email
    }
  });

  res.status(200).json({
    success: true,
    data: {
      accessToken,
      user: sanitizeUser(user)
    },
    message: "MFA verification successful"
  });
});

const disableMfa = asyncHandler(async (req, res) => {
  const payload = validatePayload(mfaDisableSchema, req.body || {});
  const user = await loadUserWithPasswordAndMfa(req.user._id);
  if (!user || !user.mfaEnabled || !user.mfaSecret) {
    throw createHttpError(400, "MFA is not enabled");
  }

  const passwordMatches = await bcrypt.compare(payload.currentPassword, user.passwordHash);
  if (!passwordMatches) {
    throw createHttpError(400, "Current password is incorrect");
  }

  const decryptedSecret = decryptSecret(user.mfaSecret);
  if (!verifyTotpCode(decryptedSecret, payload.code)) {
    throw createHttpError(400, "Invalid MFA code");
  }

  user.mfaSecret = null;
  user.mfaEnabled = false;
  await user.save();

  await createAuditLog({
    req,
    action: "MFA_DISABLED",
    entityType: "User",
    entityId: user._id,
    before: null,
    after: {
      email: user.email,
      mfaEnabled: false
    }
  });

  res.status(200).json({
    success: true,
    data: null,
    message: "MFA disabled successfully"
  });
});

const forgotPassword = asyncHandler(async (req, res) => {
  const payload = validatePayload(forgotPasswordSchema, req.body || {});
  const email = payload.email.trim().toLowerCase();

  const user = await User.findOne({ email }).select("+passwordResetToken");
  let rawToken = null;

  if (user && user.isActive) {
    rawToken = await saveOneTimeTokenForUser(user);
    await createAuditLog({
      req: {
        ...req,
        user: {
          _id: user._id,
          orgId: user.orgId,
          role: user.role
        }
      },
      action: "PASSWORD_RESET_REQUESTED",
      entityType: "User",
      entityId: user._id,
      before: null,
      after: {
        email: user.email,
        expiresAt: user.passwordResetExpiry
      }
    });
  }

  res.status(200).json(buildForgotPasswordResponse(rawToken));
});

const resetPassword = asyncHandler(async (req, res) => {
  const payload = validatePayload(tokenPasswordSchema, req.body || {});
  assertStrongPassword(payload.newPassword);

  const user = await findUserByOneTimeToken(payload.token);
  if (!user) {
    throw createHttpError(400, "Invalid or expired token");
  }

  if (!user.passwordResetExpiry || user.passwordResetExpiry.getTime() <= Date.now()) {
    throw createHttpError(400, "Invalid or expired token");
  }

  await completePasswordSet(user, payload.newPassword);

  await createAuditLog({
    req: {
      ...req,
      user: {
        _id: user._id,
        orgId: user.orgId,
        role: user.role
      }
    },
    action: "PASSWORD_RESET_COMPLETED",
    entityType: "User",
    entityId: user._id,
    before: null,
    after: {
      email: user.email
    }
  });

  res.status(200).json({
    success: true,
    data: null,
    message: "Password reset successful"
  });
});

const acceptInvite = asyncHandler(async (req, res) => {
  const payload = validatePayload(tokenPasswordSchema, req.body || {});
  assertStrongPassword(payload.newPassword);

  const user = await findUserByOneTimeToken(payload.token);
  if (!user) {
    throw createHttpError(400, "Invalid or expired token");
  }

  if (!user.passwordResetExpiry || user.passwordResetExpiry.getTime() <= Date.now()) {
    throw createHttpError(400, "Invalid or expired token");
  }

  await completePasswordSet(user, payload.newPassword);
  user.isActive = true;
  await user.save();

  await createAuditLog({
    req: {
      ...req,
      user: {
        _id: user._id,
        orgId: user.orgId,
        role: user.role
      }
    },
    action: "INVITE_ACCEPTED",
    entityType: "User",
    entityId: user._id,
    before: null,
    after: {
      email: user.email,
      isActive: user.isActive
    }
  });

  res.status(200).json({
    success: true,
    data: null,
    message: "Invite accepted successfully"
  });
});

module.exports = {
  login,
  refresh,
  logout,
  logoutAll,
  listSessions,
  revokeSpecificSession,
  changePassword,
  forgotPassword,
  resetPassword,
  acceptInvite,
  startMfaSetup,
  verifyMfaSetup,
  verifyMfaLogin,
  disableMfa
};
