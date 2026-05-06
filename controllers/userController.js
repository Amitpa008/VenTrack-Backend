const bcrypt = require("bcryptjs");

const { User, Vendor } = require("../models");
const { buildOrgScopedQuery } = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const {
  Joi,
  rejectArrayOrObjectQueryParams,
  validatePayload,
  escapeRegex
} = require("../utils/validators");
const { ACCESS_TOKEN_PASSWORD_COST, ACCESS_TOKEN_MIN_PASSWORD_LENGTH } = require("../constants/auth");

const phoneNumberSchema = Joi.string()
  .trim()
  .custom((value, helpers) => {
    if (!/^\+?[0-9 -]+$/.test(value)) {
      return helpers.message("phoneNumber may only contain digits, spaces, hyphen, and an optional leading +");
    }

    const normalizedDigits = value.replace(/[ -]/g, "").replace(/^\+/, "");
    if (normalizedDigits.length < 7 || normalizedDigits.length > 20) {
      return helpers.message("phoneNumber must contain between 7 and 20 digits");
    }

    return value;
  }, "phone number validation");

const userCreateSchema = Joi.object({
  name: Joi.string().trim().min(1).max(200).required(),
  email: Joi.string().trim().email().required(),
  phoneNumber: phoneNumberSchema.allow(null, ""),
  role: Joi.string().valid("super_admin", "admin", "compliance_officer", "viewer", "vendor_contact").required(),
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ""),
  temporaryPassword: Joi.string().min(ACCESS_TOKEN_MIN_PASSWORD_LENGTH).max(128).required()
}).unknown(false);

const userUpdateSchema = Joi.object({
  name: Joi.string().trim().min(1).max(200),
  email: Joi.string().trim().email(),
  phoneNumber: phoneNumberSchema.allow(null, ""),
  role: Joi.string().valid("super_admin", "admin", "compliance_officer", "viewer", "vendor_contact"),
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, "")
}).min(1).unknown(false);

const userStatusSchema = Joi.object({
  isActive: Joi.boolean().required()
}).unknown(false);

function sanitizeUserPayload(payload = {}) {
  const nextPayload = { ...payload };
  delete nextPayload.orgId;
  return nextPayload;
}

function buildUserSnapshot(user) {
  return {
    _id: user._id,
    orgId: user.orgId,
    name: user.name,
    email: user.email,
    phoneNumber: user.phoneNumber || null,
    role: user.role,
    vendorId: user.vendorId,
    isActive: user.isActive,
    lastLogin: user.lastLogin,
    mfaEnabled: user.mfaEnabled
  };
}

function sanitizeUserResponse(user) {
  const plainUser = typeof user.toObject === "function" ? user.toObject() : { ...user };
  delete plainUser.passwordHash;
  delete plainUser.mfaSecret;
  delete plainUser.passwordResetToken;
  delete plainUser.failedLoginCount;
  delete plainUser.lockedUntil;
  delete plainUser.passwordResetExpiry;
  delete plainUser.__v;
  return plainUser;
}

function normalizeVendorId(value) {
  return value ? value.toString() : null;
}

async function ensureEmailUnique(email, excludingUserId = null) {
  const existing = await User.findOne({ email });
  if (existing && (!excludingUserId || existing._id.toString() !== excludingUserId.toString())) {
    throw createHttpError(409, "A user with this email already exists");
  }
}

async function validateRoleVendorConstraints(req, payload) {
  const role = payload.role;
  const vendorId = normalizeVendorId(payload.vendorId);

  if (role === "vendor_contact" && !vendorId) {
    throw createHttpError(400, "vendor_contact users must have vendorId");
  }

  if (role !== "vendor_contact" && vendorId) {
    throw createHttpError(400, "Only vendor_contact users may have vendorId");
  }

  if (role === "vendor_contact" && vendorId) {
    const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: vendorId }));
    if (!vendor) {
      throw createHttpError(400, "vendorId must belong to the same organisation");
    }
  }
}

async function ensureCanDeactivateSelf(req, targetUser, nextIsActive) {
  if (nextIsActive !== false) {
    return;
  }

  if (req.user._id.toString() !== targetUser._id.toString()) {
    return;
  }

  if (!["admin", "super_admin"].includes(targetUser.role) || targetUser.isActive === false) {
    return;
  }

  const activeAdmins = await User.countDocuments(
    buildOrgScopedQuery(req, {
      role: { $in: ["admin", "super_admin"] },
      isActive: true
    })
  );

  if (activeAdmins <= 1) {
    throw createHttpError(400, "You cannot deactivate the only active admin account in the organisation");
  }
}

const listUsers = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["role", "isActive", "search"]);

  const filters = validatePayload(
    Joi.object({
      role: Joi.string().valid("super_admin", "admin", "compliance_officer", "viewer", "vendor_contact"),
      isActive: Joi.string().valid("true", "false"),
      search: Joi.string().trim().max(200)
    }).unknown(false),
    req.query
  );

  const query = buildOrgScopedQuery(req, {});

  if (filters.role) {
    query.role = filters.role;
  }

  if (filters.isActive !== undefined) {
    query.isActive = filters.isActive === "true";
  }

  if (filters.search) {
    const regex = new RegExp(escapeRegex(filters.search), "i");
    query.$or = [{ name: regex }, { email: regex }, { phoneNumber: regex }];
  }

  const users = await User.find(query).sort({ createdAt: -1 }).lean();

  res.status(200).json({
    success: true,
    data: users.map(sanitizeUserResponse),
    message: "Users fetched successfully"
  });
});

const createUser = asyncHandler(async (req, res) => {
  const rawPayload = sanitizeUserPayload(req.body);
  if (Object.prototype.hasOwnProperty.call(rawPayload, "passwordHash")) {
    throw createHttpError(400, "passwordHash cannot be set directly");
  }

  const payload = validatePayload(userCreateSchema, rawPayload);
  payload.email = payload.email.toLowerCase();
  await ensureEmailUnique(payload.email);
  await validateRoleVendorConstraints(req, payload);

  const user = new User({
    name: payload.name,
    email: payload.email,
    phoneNumber: payload.phoneNumber || null,
    role: payload.role,
    vendorId: payload.role === "vendor_contact" ? payload.vendorId : null,
    orgId: req.user.orgId,
    passwordHash: await bcrypt.hash(payload.temporaryPassword, ACCESS_TOKEN_PASSWORD_COST),
    isActive: true
  });

  await user.save();
  await createAuditLog({
    req,
    action: "USER_CREATED",
    entityType: "User",
    entityId: user._id,
    before: null,
    after: buildUserSnapshot(user.toObject())
  });

  res.status(201).json({
    success: true,
    data: sanitizeUserResponse(user),
    message: "User created successfully"
  });
});

const getUserById = asyncHandler(async (req, res) => {
  if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
    throw createHttpError(400, "user id must be a valid ObjectId");
  }

  const user = await User.findOne(buildOrgScopedQuery(req, { _id: req.params.id })).lean();
  if (!user) {
    throw createHttpError(404, "User not found");
  }

  res.status(200).json({
    success: true,
    data: sanitizeUserResponse(user),
    message: "User fetched successfully"
  });
});

const updateUser = asyncHandler(async (req, res) => {
  if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
    throw createHttpError(400, "user id must be a valid ObjectId");
  }

  const rawPayload = sanitizeUserPayload(req.body);
  if (Object.prototype.hasOwnProperty.call(rawPayload, "passwordHash")) {
    throw createHttpError(400, "passwordHash cannot be set directly");
  }

  const payload = validatePayload(userUpdateSchema, rawPayload);
  if (payload.email) {
    payload.email = payload.email.toLowerCase();
  }

  const user = await User.findOne(buildOrgScopedQuery(req, { _id: req.params.id }));
  if (!user) {
    throw createHttpError(404, "User not found");
  }

  const nextRole = payload.role || user.role;
  const nextVendorId = payload.vendorId !== undefined ? normalizeVendorId(payload.vendorId) : normalizeVendorId(user.vendorId);
  await validateRoleVendorConstraints(req, { role: nextRole, vendorId: nextVendorId });

  if (payload.email && payload.email !== user.email) {
    await ensureEmailUnique(payload.email, user._id);
  }

  const before = buildUserSnapshot(user.toObject());
  if (payload.name !== undefined) {
    user.name = payload.name;
  }
  if (payload.email !== undefined) {
    user.email = payload.email;
  }
  if (payload.phoneNumber !== undefined) {
    user.phoneNumber = payload.phoneNumber || null;
  }
  if (payload.role !== undefined) {
    user.role = payload.role;
  }
  if (payload.vendorId !== undefined || nextRole !== "vendor_contact") {
    user.vendorId = nextRole === "vendor_contact" ? nextVendorId : null;
  }

  await user.save();

  await createAuditLog({
    req,
    action: "USER_UPDATED",
    entityType: "User",
    entityId: user._id,
    before,
    after: buildUserSnapshot(user.toObject())
  });

  res.status(200).json({
    success: true,
    data: sanitizeUserResponse(user),
    message: "User updated successfully"
  });
});

const updateUserStatus = asyncHandler(async (req, res) => {
  if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
    throw createHttpError(400, "user id must be a valid ObjectId");
  }

  const payload = validatePayload(userStatusSchema, sanitizeUserPayload(req.body));
  const user = await User.findOne(buildOrgScopedQuery(req, { _id: req.params.id }));
  if (!user) {
    throw createHttpError(404, "User not found");
  }

  await ensureCanDeactivateSelf(req, user, payload.isActive);

  const before = buildUserSnapshot(user.toObject());
  user.isActive = payload.isActive;
  await user.save();

  await createAuditLog({
    req,
    action: "USER_STATUS_CHANGED",
    entityType: "User",
    entityId: user._id,
    before,
    after: buildUserSnapshot(user.toObject())
  });

  res.status(200).json({
    success: true,
    data: sanitizeUserResponse(user),
    message: "User status updated successfully"
  });
});

module.exports = {
  listUsers,
  createUser,
  getUserById,
  updateUser,
  updateUserStatus
};
