const { Deficiency, Vendor, User, Document, MonthlySubmission } = require("../models");
const { buildOrgScopedQuery, buildVendorScopedQuery } = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const {
  createMissingProofDeficiency,
  createRejectedProofDeficiency,
  createExpiredDocumentDeficiency,
  createNANotApprovedDeficiency
} = require("../services/deficiencyService");
const { recomputeAndStoreVendorRisk } = require("../services/riskEngine");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const {
  Joi,
  restrictedFreeText,
  rejectArrayOrObjectQueryParams,
  validatePayload,
  parseBooleanLike
} = require("../utils/validators");

const deficiencyCreateSchema = Joi.object({
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required(),
  month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).allow(null, ""),
  deficiencyType: Joi.string()
    .valid("MissingProof", "ExpiredLicence", "ExpiredContract", "MissingDeclaration", "IncidentUndisclosed", "NANotApproved", "Other")
    .required(),
  complianceItem: Joi.string()
    .valid("EPF", "ESIC", "PT", "LWF", "CLRA", "POSH", "Declaration", "Incident", "LabourLicence", "Contract")
    .required(),
  description: restrictedFreeText.min(1).max(2000).required(),
  severity: Joi.string().valid("Low", "Medium", "High", "Critical").required(),
  autoCreated: Joi.boolean().default(false)
}).unknown(false);

const deficiencyStatusSchema = Joi.object({
  status: Joi.string()
    .valid("Assigned", "Response Submitted", "Accepted", "Rejected", "Closed", "Escalated")
    .required(),
  comment: restrictedFreeText.allow("", null).max(2000)
}).unknown(false);

const deficiencyResponseSchema = Joi.object({
  comment: restrictedFreeText.allow("", null).max(2000),
  fileId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, "")
})
  .or("comment", "fileId")
  .unknown(false);

const deficiencyAssignSchema = Joi.object({
  assignedTo: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required(),
  comment: restrictedFreeText.allow("", null).max(2000)
}).unknown(false);

const allowedListQueryKeys = ["vendorId", "status", "severity", "month", "deficiencyType", "autoCreated", "page", "limit"];

const STATUS_TRANSITIONS = Object.freeze({
  Open: new Set(["Assigned", "Response Submitted", "Escalated", "Closed"]),
  Assigned: new Set(["Response Submitted", "Escalated", "Closed"]),
  "Response Submitted": new Set(["Accepted", "Rejected", "Closed"]),
  Accepted: new Set(["Closed"]),
  Rejected: new Set(["Assigned", "Escalated", "Closed"]),
  Escalated: new Set(["Response Submitted", "Closed"]),
  Closed: new Set([])
});

function sanitizeDeficiencyPayload(payload = {}) {
  const nextPayload = { ...payload };
  delete nextPayload.orgId;
  return nextPayload;
}

function buildDeficiencySnapshot(deficiency) {
  return {
    _id: deficiency._id,
    orgId: deficiency.orgId,
    vendorId: deficiency.vendorId,
    month: deficiency.month || null,
    deficiencyType: deficiency.deficiencyType,
    complianceItem: deficiency.complianceItem,
    description: deficiency.description,
    severity: deficiency.severity,
    status: deficiency.status,
    assignedTo: deficiency.assignedTo,
    resolvedAt: deficiency.resolvedAt,
    autoCreated: deficiency.autoCreated,
    timeline: deficiency.timeline
  };
}

function buildRiskAuditSnapshot(vendor, breakdown) {
  return {
    vendorId: vendor._id,
    riskScore: vendor.riskScore,
    riskLevel: vendor.riskLevel,
    rawScore: breakdown.totals.rawScore,
    manualCriticality: breakdown.manualCriticality,
    overduePendingItemCount: breakdown.overduePendingItems.length,
    rejectedItemCount: breakdown.rejectedItems.length,
    documentExpiryCount: breakdown.documentExpiry.length,
    openDeficiencyCount: breakdown.openDeficiencies.length
  };
}

function appendTimelineEvent(deficiency, event) {
  deficiency.timeline.push({
    actorId: event.actorId || null,
    actorRole: event.actorRole || null,
    action: event.action,
    comment: event.comment || null,
    fileId: event.fileId || null,
    newStatus: event.newStatus || null,
    createdAt: event.createdAt || new Date()
  });
}

async function ensureVendorInOrg(req, vendorId) {
  const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: vendorId }));
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }
  return vendor;
}

async function ensureAssignableUserInOrg(req, userId) {
  const user = await User.findOne(
    buildOrgScopedQuery(req, {
      _id: userId,
      isActive: true
    })
  );

  if (!user) {
    throw createHttpError(400, "assignedTo must be an active user in the same organisation");
  }

  return user;
}

async function ensureResponseFile(req, vendorId, fileId) {
  if (!fileId) {
    return null;
  }

  const document = await Document.findOne(
    buildOrgScopedQuery(req, {
      _id: fileId,
      vendorId,
      isDeleted: false
    })
  ).lean();

  if (!document) {
    throw createHttpError(400, "fileId must belong to the same organisation and vendor");
  }

  return document;
}

async function loadDeficiency(req, id, useLean = false) {
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    throw createHttpError(400, "deficiency id must be a valid ObjectId");
  }

  const query = buildVendorScopedQuery(req, { _id: id });
  const result = Deficiency.findOne(query);
  const deficiency = useLean ? await result.lean() : await result;

  if (!deficiency) {
    throw createHttpError(404, "Deficiency not found");
  }

  return deficiency;
}

function assertAllowedTransition(currentStatus, nextStatus) {
  const allowed = STATUS_TRANSITIONS[currentStatus];
  if (!allowed || !allowed.has(nextStatus)) {
    throw createHttpError(400, `Cannot change deficiency status from ${currentStatus} to ${nextStatus}`);
  }
}

async function auditRiskRecompute(req, vendorId, beforeRisk) {
  const { vendor, breakdown } = await recomputeAndStoreVendorRisk(vendorId, req.user.orgId);
  await createAuditLog({
    req,
    action: "VENDOR_RISK_RECOMPUTED",
    entityType: "Vendor",
    entityId: vendor._id,
    before: beforeRisk,
    after: buildRiskAuditSnapshot(vendor, breakdown)
  });

  return { vendor, breakdown };
}

const listDeficiencies = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, allowedListQueryKeys);

  const filters = validatePayload(
    Joi.object({
      vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
      status: Joi.string().valid("Open", "Assigned", "Response Submitted", "Accepted", "Rejected", "Closed", "Escalated"),
      severity: Joi.string().valid("Low", "Medium", "High", "Critical"),
      month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
      deficiencyType: Joi.string().valid(
        "MissingProof",
        "ExpiredLicence",
        "ExpiredContract",
        "MissingDeclaration",
        "IncidentUndisclosed",
        "NANotApproved",
        "Other"
      ),
      autoCreated: Joi.string().valid("true", "false"),
      page: Joi.string().pattern(/^\d+$/),
      limit: Joi.string().pattern(/^\d+$/)
    }).unknown(false),
    req.query
  );
  const page = Math.max(Number(filters.page || 1), 1);
  const limit = Math.min(Math.max(Number(filters.limit || 10), 1), 100);
  const skip = (page - 1) * limit;

  const query = buildVendorScopedQuery(req, {});

  if (filters.vendorId && req.user.role !== "vendor_contact") {
    query.vendorId = filters.vendorId;
  }

  if (filters.status) {
    query.status = filters.status;
  }

  if (filters.severity) {
    query.severity = filters.severity;
  }

  if (filters.month) {
    query.month = filters.month;
  }

  if (filters.deficiencyType) {
    query.deficiencyType = filters.deficiencyType;
  }

  if (filters.autoCreated !== undefined) {
    query.autoCreated = parseBooleanLike(filters.autoCreated);
  }

  const total = await Deficiency.countDocuments(query);
  const deficiencies = await Deficiency.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean();
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

  res.status(200).json({
    success: true,
    data: deficiencies,
    message: "Deficiencies fetched successfully",
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1
    }
  });
});

const createDeficiency = asyncHandler(async (req, res) => {
  const payload = validatePayload(deficiencyCreateSchema, sanitizeDeficiencyPayload(req.body));
  const vendor = await ensureVendorInOrg(req, payload.vendorId);

  const deficiency = new Deficiency({
    ...payload,
    orgId: req.user.orgId,
    vendorId: vendor._id,
    month: payload.month || null
  });

  appendTimelineEvent(deficiency, {
    actorId: req.user._id,
    actorRole: req.user.role,
    action: "Created",
    comment: deficiency.description
  });

  await deficiency.save();
  await createAuditLog({
    req,
    action: "DEFICIENCY_CREATED",
    entityType: "Deficiency",
    entityId: deficiency._id,
    before: null,
    after: buildDeficiencySnapshot(deficiency.toObject())
  });

  await auditRiskRecompute(req, vendor._id, null);

  res.status(201).json({
    success: true,
    data: deficiency.toJSON(),
    message: "Deficiency created successfully"
  });
});

const getDeficiencyById = asyncHandler(async (req, res) => {
  const deficiency = await loadDeficiency(req, req.params.id, true);
  res.status(200).json({
    success: true,
    data: deficiency,
    message: "Deficiency fetched successfully"
  });
});

const updateDeficiencyStatus = asyncHandler(async (req, res) => {
  const payload = validatePayload(deficiencyStatusSchema, sanitizeDeficiencyPayload(req.body));
  const deficiency = await loadDeficiency(req, req.params.id);
  assertAllowedTransition(deficiency.status, payload.status);

  const before = buildDeficiencySnapshot(deficiency.toObject());
  deficiency.status = payload.status;
  deficiency.resolvedAt = ["Accepted", "Closed"].includes(payload.status) ? new Date() : null;
  appendTimelineEvent(deficiency, {
    actorId: req.user._id,
    actorRole: req.user.role,
    action: payload.status === "Escalated" ? "Escalated" : "StatusChanged",
    comment: payload.comment || null,
    newStatus: payload.status
  });
  await deficiency.save();

  await createAuditLog({
    req,
    action: "DEFICIENCY_STATUS_CHANGED",
    entityType: "Deficiency",
    entityId: deficiency._id,
    before,
    after: buildDeficiencySnapshot(deficiency.toObject())
  });

  await auditRiskRecompute(req, deficiency.vendorId, null);

  res.status(200).json({
    success: true,
    data: deficiency.toJSON(),
    message: "Deficiency status updated successfully"
  });
});

const submitDeficiencyResponse = asyncHandler(async (req, res) => {
  const payload = validatePayload(deficiencyResponseSchema, sanitizeDeficiencyPayload(req.body));
  const deficiency = await loadDeficiency(req, req.params.id);
  await ensureResponseFile(req, deficiency.vendorId, payload.fileId);
  assertAllowedTransition(deficiency.status, "Response Submitted");

  const before = buildDeficiencySnapshot(deficiency.toObject());
  deficiency.status = "Response Submitted";
  appendTimelineEvent(deficiency, {
    actorId: req.user._id,
    actorRole: req.user.role,
    action: "ResponseSubmitted",
    comment: payload.comment || null,
    fileId: payload.fileId || null,
    newStatus: "Response Submitted"
  });
  await deficiency.save();

  await createAuditLog({
    req,
    action: "DEFICIENCY_RESPONSE_SUBMITTED",
    entityType: "Deficiency",
    entityId: deficiency._id,
    before,
    after: buildDeficiencySnapshot(deficiency.toObject())
  });

  await auditRiskRecompute(req, deficiency.vendorId, null);

  res.status(200).json({
    success: true,
    data: deficiency.toJSON(),
    message: "Deficiency response submitted successfully"
  });
});

const assignDeficiency = asyncHandler(async (req, res) => {
  const payload = validatePayload(deficiencyAssignSchema, sanitizeDeficiencyPayload(req.body));
  const deficiency = await loadDeficiency(req, req.params.id);
  await ensureAssignableUserInOrg(req, payload.assignedTo);
  assertAllowedTransition(deficiency.status, "Assigned");

  const before = buildDeficiencySnapshot(deficiency.toObject());
  deficiency.assignedTo = payload.assignedTo;
  deficiency.status = "Assigned";
  appendTimelineEvent(deficiency, {
    actorId: req.user._id,
    actorRole: req.user.role,
    action: "Assigned",
    comment: payload.comment || null,
    newStatus: "Assigned"
  });
  await deficiency.save();

  await createAuditLog({
    req,
    action: "DEFICIENCY_ASSIGNED",
    entityType: "Deficiency",
    entityId: deficiency._id,
    before,
    after: buildDeficiencySnapshot(deficiency.toObject())
  });

  await auditRiskRecompute(req, deficiency.vendorId, null);

  res.status(200).json({
    success: true,
    data: deficiency.toJSON(),
    message: "Deficiency assigned successfully"
  });
});

module.exports = {
  listDeficiencies,
  createDeficiency,
  getDeficiencyById,
  updateDeficiencyStatus,
  submitDeficiencyResponse,
  assignDeficiency,
  buildDeficiencySnapshot,
  createMissingProofDeficiency,
  createRejectedProofDeficiency,
  createExpiredDocumentDeficiency,
  createNANotApprovedDeficiency
};
