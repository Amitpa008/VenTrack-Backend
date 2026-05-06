const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const { User } = require("../models");
const { verifyAccessToken } = require("../services/authService");

const authenticate = asyncHandler(async (req, res, next) => {
  const authorizationHeader = req.get("authorization");

  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    throw createHttpError(401, "Authentication required");
  }

  const token = authorizationHeader.slice("Bearer ".length).trim();

  if (!token) {
    throw createHttpError(401, "Authentication required");
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (error) {
    throw createHttpError(401, "Invalid or expired access token");
  }

  const user = await User.findById(payload.userId);
  if (!user || !user.isActive) {
    throw createHttpError(401, "Authentication required");
  }

  req.user = {
    _id: user._id,
    orgId: user.orgId,
    role: user.role,
    vendorId: user.vendorId,
    sessionId: payload.sessionId || null
  };

  next();
});

module.exports = {
  authenticate
};
