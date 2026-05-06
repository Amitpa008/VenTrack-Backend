const mongoose = require("mongoose");
const { Vendor, Site, User } = require("../models");
const { buildOrgScopedQuery, buildVendorScopedQuery } = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const { streamEvidencePack } = require("../services/evidencePackService");
const { deriveRiskLevel, getRiskBreakdown } = require("../services/riskEngine");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const {
  Joi,
  restrictedFreeText,
  rejectArrayOrObjectQueryParams,
  validatePayload,
  escapeRegex
} = require("../utils/validators");

const vendorCreateSchema = Joi.object({
  vendorName: Joi.string().trim().min(1).max(200).required(),
  legalName: Joi.string().trim().allow("", null).max(200),
  vendorType: Joi.string().valid("Security", "Housekeeping", "Facility", "Manpower", "Payroll", "Canteen", "Transport", "Other"),
  siteIds: Joi.array().items(Joi.string().pattern(/^[0-9a-fA-F]{24}$/)).default([]),
  departmentOwner: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ""),
  complianceOwner: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ""),
  natureOfWork: restrictedFreeText.allow("", null).max(500),
  workerCountRange: Joi.string().valid("1-10", "11-20", "21-50", "51-100", "100+").allow(null, ""),
  contractStartDate: Joi.date().iso().allow(null, ""),
  contractEndDate: Joi.date().iso().allow(null, ""),
  status: Joi.string().valid("Draft", "Active", "Suspended", "Terminated"),
  manualCriticality: Joi.string().valid("None", "Low", "Medium", "High", "Critical"),
  applicableCompliances: Joi.object({
    epf: Joi.boolean(),
    esic: Joi.boolean(),
    pt: Joi.boolean(),
    lwf: Joi.boolean(),
    clra: Joi.boolean(),
    posh: Joi.boolean()
  }).default(),
  notes: restrictedFreeText.allow("", null).max(2000)
}).unknown(false);

const vendorUpdateSchema = Joi.object({
  vendorName: Joi.string().trim().min(1).max(200),
  legalName: Joi.string().trim().allow("", null).max(200),
  vendorType: Joi.string().valid("Security", "Housekeeping", "Facility", "Manpower", "Payroll", "Canteen", "Transport", "Other"),
  siteIds: Joi.array().items(Joi.string().pattern(/^[0-9a-fA-F]{24}$/)),
  departmentOwner: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ""),
  complianceOwner: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ""),
  natureOfWork: restrictedFreeText.allow("", null).max(500),
  workerCountRange: Joi.string().valid("1-10", "11-20", "21-50", "51-100", "100+").allow(null, ""),
  contractStartDate: Joi.date().iso().allow(null, ""),
  contractEndDate: Joi.date().iso().allow(null, ""),
  status: Joi.string().valid("Draft", "Active", "Suspended", "Terminated"),
  manualCriticality: Joi.string().valid("None", "Low", "Medium", "High", "Critical"),
  applicableCompliances: Joi.object({
    epf: Joi.boolean(),
    esic: Joi.boolean(),
    pt: Joi.boolean(),
    lwf: Joi.boolean(),
    clra: Joi.boolean(),
    posh: Joi.boolean()
  }),
  notes: restrictedFreeText.allow("", null).max(2000)
}).min(1).unknown(false);

const vendorStatusSchema = Joi.object({
  status: Joi.string().valid("Draft", "Active", "Suspended", "Terminated").required()
}).unknown(false);

const evidencePackQuerySchema = Joi.object({
  month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).required()
}).unknown(false);

const vendorSnapshotFields = [
  "_id",
  "orgId",
  "vendorName",
  "legalName",
  "vendorType",
  "siteIds",
  "departmentOwner",
  "complianceOwner",
  "natureOfWork",
  "workerCountRange",
  "contractStartDate",
  "contractEndDate",
  "status",
  "riskScore",
  "riskLevel",
  "manualCriticality",
  "applicableCompliances",
  "notes"
];

function buildVendorSnapshot(vendor) {
  const snapshot = {};
  vendorSnapshotFields.forEach((field) => {
    if (vendor[field] !== undefined) {
      snapshot[field] = vendor[field];
    }
  });

  return snapshot;
}

async function validateVendorAssociations(req, payload) {
  if (payload.siteIds && payload.siteIds.length > 0) {
    const siteCount = await Site.countDocuments(
      buildOrgScopedQuery(req, {
        _id: { $in: payload.siteIds }
      })
    );

    if (siteCount !== payload.siteIds.length) {
      throw createHttpError(400, "All siteIds must belong to the same organisation");
    }
  }

  const ownerIds = [payload.departmentOwner, payload.complianceOwner].filter(Boolean);
  if (ownerIds.length > 0) {
    const uniqueOwnerIds = [...new Set(ownerIds.map((value) => value.toString()))];
    const ownerCount = await User.countDocuments(
      buildOrgScopedQuery(req, {
        _id: { $in: uniqueOwnerIds },
        isActive: true
      })
    );

    if (ownerCount !== uniqueOwnerIds.length) {
      throw createHttpError(400, "departmentOwner and complianceOwner must be active users in the same organisation");
    }
  }
}

function sanitizeVendorPayload(payload) {
  const nextPayload = { ...payload };
  delete nextPayload.orgId;
  return nextPayload;
}

const listVendors = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["page", "limit", "status", "vendorType", "siteId", "riskLevel", "search"]);

  if (req.user.role === "vendor_contact") {
    throw createHttpError(403, "Vendor directory is not available for this role");
  }

  const page = req.query.page ? Number(req.query.page) : 1;
  const limit = req.query.limit ? Number(req.query.limit) : 10;

  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw createHttpError(400, "page and limit must be valid positive integers");
  }

  const query = buildOrgScopedQuery(req, {});

  const filterSchema = Joi.object({
    status: Joi.string().valid("Draft", "Active", "Suspended", "Terminated"),
    vendorType: Joi.string().valid("Security", "Housekeeping", "Facility", "Manpower", "Payroll", "Canteen", "Transport", "Other"),
    siteId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
    riskLevel: Joi.string().valid("Low", "Medium", "High", "Critical"),
    search: Joi.string().trim().max(200),
    page: Joi.any(),
    limit: Joi.any()
  }).unknown(false);

  const filters = validatePayload(filterSchema, req.query);

  if (filters.status) {
    query.status = filters.status;
  }

  if (filters.vendorType) {
    query.vendorType = filters.vendorType;
  }

  if (filters.siteId) {
    query.siteIds = filters.siteId;
  }

  if (filters.riskLevel) {
    query.riskLevel = filters.riskLevel;
  }

  if (filters.search) {
    const regex = new RegExp(escapeRegex(filters.search), "i");
    query.$or = [{ vendorName: regex }, { legalName: regex }];
  }

  const [vendors, total] = await Promise.all([
    Vendor.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Vendor.countDocuments(query)
  ]);

  res.status(200).json({
    success: true,
    data: vendors,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1
    },
    message: "Vendors fetched successfully"
  });
});

const createVendor = asyncHandler(async (req, res) => {
  const rawPayload = sanitizeVendorPayload(req.body);
  if (Object.prototype.hasOwnProperty.call(rawPayload, "riskLevel") || Object.prototype.hasOwnProperty.call(rawPayload, "riskScore")) {
    throw createHttpError(400, "riskLevel and riskScore cannot be set directly");
  }

  const payload = validatePayload(vendorCreateSchema, rawPayload);
  await validateVendorAssociations(req, payload);

  const vendor = new Vendor({
    ...payload,
    orgId: req.user.orgId
  });
  vendor.riskLevel = deriveRiskLevel(vendor.riskScore);

  await vendor.save();
  await createAuditLog({
    req,
    action: "VENDOR_CREATED",
    entityType: "Vendor",
    entityId: vendor._id,
    before: null,
    after: buildVendorSnapshot(vendor.toObject())
  });

  res.status(201).json({
    success: true,
    data: vendor.toJSON(),
    message: "Vendor created successfully"
  });
});

const getVendorById = asyncHandler(async (req, res) => {
  const query = buildVendorScopedQuery(req, { _id: req.params.id });
  if (req.user.role === "vendor_contact") {
    delete query.vendorId;
    query._id = req.user.vendorId;
  }

  const vendor = await Vendor.findOne(query).lean();
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  res.status(200).json({
    success: true,
    data: vendor,
    message: "Vendor fetched successfully"
  });
});

const updateVendor = asyncHandler(async (req, res) => {
  const rawPayload = sanitizeVendorPayload(req.body);
  if (Object.prototype.hasOwnProperty.call(rawPayload, "riskLevel") || Object.prototype.hasOwnProperty.call(rawPayload, "riskScore")) {
    throw createHttpError(400, "riskLevel and riskScore cannot be set directly");
  }

  const payload = validatePayload(vendorUpdateSchema, rawPayload);
  await validateVendorAssociations(req, payload);

  const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: req.params.id }));
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  const before = buildVendorSnapshot(vendor.toObject());
  Object.assign(vendor, payload);
  vendor.riskLevel = deriveRiskLevel(vendor.riskScore);
  await vendor.save();

  await createAuditLog({
    req,
    action: "VENDOR_UPDATED",
    entityType: "Vendor",
    entityId: vendor._id,
    before,
    after: buildVendorSnapshot(vendor.toObject())
  });

  res.status(200).json({
    success: true,
    data: vendor.toJSON(),
    message: "Vendor updated successfully"
  });
});

const updateVendorStatus = asyncHandler(async (req, res) => {
  const payload = validatePayload(vendorStatusSchema, sanitizeVendorPayload(req.body));
  const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: req.params.id }));

  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  const before = buildVendorSnapshot(vendor.toObject());
  vendor.status = payload.status;
  await vendor.save();

  await createAuditLog({
    req,
    action: "VENDOR_STATUS_CHANGED",
    entityType: "Vendor",
    entityId: vendor._id,
    before,
    after: buildVendorSnapshot(vendor.toObject())
  });

  res.status(200).json({
    success: true,
    data: vendor.toJSON(),
    message: "Vendor status updated successfully"
  });
});

const getVendorRisk = asyncHandler(async (req, res) => {
  const query = buildOrgScopedQuery(req, { _id: req.params.id });
  if (req.user.role === "vendor_contact") {
    query._id = req.user.vendorId;
  }

  const vendor = await Vendor.findOne(query).lean();
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  const breakdown = await getRiskBreakdown(vendor._id, req.user.orgId);

  res.status(200).json({
    success: true,
    data: {
      vendorId: vendor._id,
      riskScore: breakdown.totals.cappedScore,
      riskLevel: breakdown.totals.riskLevel,
      manualCriticality: breakdown.manualCriticality.value,
      breakdown
    },
    message: "Vendor risk fetched successfully"
  });
});

const generateVendorEvidencePack = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["month"]);
  const query = validatePayload(evidencePackQuerySchema, req.query);

  if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
    throw createHttpError(400, "vendor id must be a valid ObjectId");
  }

  const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: req.params.id })).lean();
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  const result = await streamEvidencePack({
    req,
    res,
    vendorId: vendor._id,
    month: query.month
  });

  await createAuditLog({
    req,
    action: "EVIDENCE_PACK_GENERATED",
    entityType: "Vendor",
    entityId: vendor._id,
    before: null,
    after: {
      vendorId: vendor._id,
      month: query.month,
      includedDocumentCount: result.includedDocumentCount,
      includedDocumentBytes: result.includedDocumentBytes,
      notes: result.notes
    }
  });
});

module.exports = {
  listVendors,
  createVendor,
  getVendorById,
  updateVendor,
  updateVendorStatus,
  getVendorRisk,
  generateVendorEvidencePack,
  computeRiskLevel: deriveRiskLevel
};
