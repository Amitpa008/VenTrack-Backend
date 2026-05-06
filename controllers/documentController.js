const { Document, Vendor } = require("../models");
const {
  buildOrgScopedQuery,
  buildVendorScopedQuery
} = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const {
  createVersionedDocument,
  generateDocumentUrl,
  getVersionLineage
} = require("../services/documentService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const {
  Joi,
  restrictedFreeText,
  rejectArrayOrObjectQueryParams,
  validatePayload,
  parseBooleanLike
} = require("../utils/validators");

const documentUploadSchema = Joi.object({
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required(),
  documentType: Joi.string().valid("ComplianceProof", "Licence", "Contract", "Declaration", "Other").required(),
  documentSubType: Joi.string().trim().min(1).max(100).required(),
  month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).allow(null, ""),
  expiryDate: Joi.date().iso().allow(null, "")
}).unknown(false);

const documentPatchSchema = Joi.object({
  expiryDate: Joi.date().iso().allow(null, ""),
  documentSubType: Joi.string().trim().min(1).max(100),
  reviewStatus: Joi.string().valid("Pending", "Approved", "Rejected"),
  reviewNotes: restrictedFreeText.allow("", null).max(2000)
}).min(1).unknown(false);

function sanitizeDocumentPayload(payload = {}) {
  const nextPayload = { ...payload };
  delete nextPayload.orgId;
  return nextPayload;
}

function buildDocumentSnapshot(document) {
  return {
    _id: document._id,
    orgId: document.orgId,
    vendorId: document.vendorId,
    documentType: document.documentType,
    documentSubType: document.documentSubType,
    month: document.month,
    fileName: document.fileName,
    mimeType: document.mimeType,
    fileSizeBytes: document.fileSizeBytes,
    scanStatus: document.scanStatus,
    expiryDate: document.expiryDate,
    reviewStatus: document.reviewStatus,
    reviewNotes: document.reviewNotes,
    reviewedBy: document.reviewedBy,
    reviewedAt: document.reviewedAt,
    versionNumber: document.versionNumber,
    isCurrentVersion: document.isCurrentVersion,
    supersedesDocumentId: document.supersedesDocumentId,
    isDeleted: document.isDeleted
  };
}

function sanitizeDocumentResponse(document) {
  if (!document) {
    return document;
  }

  const nextDocument = { ...document };
  delete nextDocument.s3Key;
  delete nextDocument.s3QuarantineKey;
  delete nextDocument.__v;
  return nextDocument;
}

async function loadDocument(req, id, useLean = false, includeDeleted = true) {
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    throw createHttpError(400, "document id must be a valid ObjectId");
  }

  const query = buildVendorScopedQuery(req, { _id: id });
  if (!includeDeleted) {
    query.isDeleted = false;
  }

  const result = Document.findOne(query);
  const document = useLean ? await result.lean() : await result;
  if (!document) {
    throw createHttpError(404, "Document not found");
  }

  return document;
}

async function ensureVendorInOrg(req, vendorId) {
  const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: vendorId }));
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }
  return vendor;
}

const getExpiringDocuments = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["days"]);
  const days = req.query.days ? Number(req.query.days) : 30;
  if (!Number.isInteger(days) || days < 0 || days > 3650) {
    throw createHttpError(400, "days must be a valid positive integer");
  }

  const upperBound = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const documents = await Document.find(
    buildOrgScopedQuery(req, {
      isCurrentVersion: true,
      isDeleted: false,
      expiryDate: { $lte: upperBound }
    })
  )
    .sort({ expiryDate: 1 })
    .lean();

  res.status(200).json({
    success: true,
    data: documents.map((document) => sanitizeDocumentResponse(document)),
    message: "Expiring documents fetched successfully"
  });
});

const getDocumentById = asyncHandler(async (req, res) => {
  const document = await loadDocument(req, req.params.id, true, false);

  res.status(200).json({
    success: true,
    data: sanitizeDocumentResponse(document),
    message: "Document fetched successfully"
  });
});

const listDocuments = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, [
    "vendorId",
    "documentType",
    "documentSubType",
    "month",
    "scanStatus",
    "reviewStatus",
    "expiringWithinDays",
    "page",
    "limit"
  ]);

  const filterSchema = Joi.object({
    vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
    documentType: Joi.string().valid("ComplianceProof", "Licence", "Contract", "Declaration", "Other"),
    documentSubType: Joi.string().trim().max(100),
    month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
    scanStatus: Joi.string().valid("PendingScan", "Clean", "Infected", "ScanFailed", "Quarantined"),
    reviewStatus: Joi.string().valid("Pending", "Approved", "Rejected"),
    expiringWithinDays: Joi.string().pattern(/^\d+$/),
    page: Joi.string().pattern(/^\d+$/),
    limit: Joi.string().pattern(/^\d+$/)
  }).unknown(false);
  const filters = validatePayload(filterSchema, req.query);
  const page = Math.max(Number(filters.page || 1), 1);
  const limit = Math.min(Math.max(Number(filters.limit || 10), 1), 100);
  const skip = (page - 1) * limit;

  const query = buildVendorScopedQuery(req, {
    isCurrentVersion: true,
    isDeleted: false
  });

  if (filters.vendorId && req.user.role !== "vendor_contact") {
    query.vendorId = filters.vendorId;
  }
  if (filters.documentType) {
    query.documentType = filters.documentType;
  }
  if (filters.documentSubType) {
    query.documentSubType = filters.documentSubType;
  }
  if (filters.month) {
    query.month = filters.month;
  }
  if (filters.scanStatus) {
    query.scanStatus = filters.scanStatus;
  }
  if (filters.reviewStatus) {
    query.reviewStatus = filters.reviewStatus;
  }
  if (filters.expiringWithinDays) {
    const days = Number(filters.expiringWithinDays);
    query.expiryDate = { $lte: new Date(Date.now() + days * 24 * 60 * 60 * 1000) };
  }

  const total = await Document.countDocuments(query);
  const documents = await Document.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean();
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

  res.status(200).json({
    success: true,
    data: documents.map((document) => sanitizeDocumentResponse(document)),
    message: "Documents fetched successfully",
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

const uploadDocument = asyncHandler(async (req, res) => {
  const payload = validatePayload(documentUploadSchema, sanitizeDocumentPayload(req.body));
  await ensureVendorInOrg(req, payload.vendorId);

  const document = await createVersionedDocument({
    req,
    file: req.file,
    vendorId: payload.vendorId,
    documentType: payload.documentType,
    documentSubType: payload.documentSubType,
    month: payload.month || null,
    expiryDate: payload.expiryDate || null
  });

  await createAuditLog({
    req,
    action: "DOCUMENT_UPLOADED",
    entityType: "Document",
    entityId: document._id,
    before: null,
    after: buildDocumentSnapshot(document.toObject())
  });

  res.status(201).json({
    success: true,
    data: document.toJSON(),
    message: "Document uploaded successfully"
  });
});

const getDocumentUrl = asyncHandler(async (req, res) => {
  const document = await loadDocument(req, req.params.id, false, false);
  const url = await generateDocumentUrl(document, 900);

  await createAuditLog({
    req,
    action: "DOCUMENT_VIEW_URL_GENERATED",
    entityType: "Document",
    entityId: document._id,
    before: null,
    after: {
      documentId: document._id,
      scanStatus: document.scanStatus
    }
  });

  res.status(200).json({
    success: true,
    data: {
      url
    },
    message: "Document URL generated successfully"
  });
});

const getDocumentVersions = asyncHandler(async (req, res) => {
  const includeDeleted = parseBooleanLike(req.query.includeDeleted);
  if (req.query.includeDeleted !== undefined && includeDeleted === null) {
    throw createHttpError(400, "includeDeleted must be true or false");
  }

  const document = await loadDocument(req, req.params.id, false, true);
  const allowDeleted = includeDeleted === true && (req.user.role === "admin" || req.user.role === "super_admin");
  const versions = await getVersionLineage(document, allowDeleted);

  res.status(200).json({
    success: true,
    data: versions.map((entry) => sanitizeDocumentResponse(entry)),
    message: "Document versions fetched successfully"
  });
});

const updateDocumentMetadata = asyncHandler(async (req, res) => {
  const payload = validatePayload(documentPatchSchema, sanitizeDocumentPayload(req.body));
  const document = await loadDocument(req, req.params.id, false, false);
  const before = buildDocumentSnapshot(document.toObject());

  Object.assign(document, payload);
  if (payload.reviewStatus && ["Approved", "Rejected"].includes(payload.reviewStatus)) {
    document.reviewedBy = req.user._id;
    document.reviewedAt = new Date();
  }
  await document.save();

  await createAuditLog({
    req,
    action: "DOCUMENT_METADATA_UPDATED",
    entityType: "Document",
    entityId: document._id,
    before,
    after: buildDocumentSnapshot(document.toObject())
  });

  res.status(200).json({
    success: true,
    data: document.toJSON(),
    message: "Document metadata updated successfully"
  });
});

const softDeleteDocument = asyncHandler(async (req, res) => {
  const document = await loadDocument(req, req.params.id, false, false);
  const before = buildDocumentSnapshot(document.toObject());

  document.isDeleted = true;
  document.deletedAt = new Date();
  document.deletedBy = req.user._id;
  await document.save();

  await createAuditLog({
    req,
    action: "DOCUMENT_SOFT_DELETED",
    entityType: "Document",
    entityId: document._id,
    before,
    after: buildDocumentSnapshot(document.toObject())
  });

  res.status(200).json({
    success: true,
    data: document.toJSON(),
    message: "Document deleted successfully"
  });
});

module.exports = {
  getExpiringDocuments,
  getDocumentById,
  listDocuments,
  uploadDocument,
  getDocumentUrl,
  getDocumentVersions,
  updateDocumentMetadata,
  softDeleteDocument,
  buildDocumentSnapshot,
  sanitizeDocumentResponse
};
