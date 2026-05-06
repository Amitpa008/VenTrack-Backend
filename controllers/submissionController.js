const { MonthlySubmission, Vendor, OrgSettings, Document, Deficiency, Site, User } = require("../models");
const { buildOrgScopedQuery, buildVendorScopedQuery } = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const { createVersionedDocument, attachProofDocumentToSubmission } = require("../services/documentService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const {
  Joi,
  rejectArrayOrObjectQueryParams,
  validatePayload,
  escapeRegex,
  restrictedFreeText
} = require("../utils/validators");

const ITEM_KEY_TO_VENDOR_FLAG = {
  EPF: "epf",
  ESIC: "esic",
  PT: "pt",
  LWF: "lwf",
  CLRA: "clra",
  POSH: "posh"
};

const itemUpdateSchema = Joi.object({
  status: Joi.string().valid("Pending", "Submitted", "Approved", "Rejected"),
  reviewStatus: Joi.string().valid("Pending", "Approved", "Rejected"),
  reviewNotes: Joi.string().trim().allow("", null).max(2000),
  rejectionReason: Joi.string().trim().allow("", null).max(2000)
}).min(1).unknown(false);

const naSchema = Joi.object({
  naReason: Joi.string().trim().min(20).max(2000).required()
}).unknown(false);

const naReviewSchema = Joi.object({
  approvalStatus: Joi.string().valid("Approved", "Rejected").required(),
  reviewNotes: Joi.string().trim().allow("", null).max(2000),
  rejectionReason: Joi.string().trim().allow("", null).max(2000)
}).unknown(false);

const submissionReviewSchema = Joi.object({
  overallStatus: Joi.string().valid("Approved", "Rejected").required(),
  reviewNotes: Joi.string().trim().allow("", null).max(2000)
}).unknown(false);

const submissionCreateSchema = Joi.object({
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required(),
  month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).required()
}).unknown(false);

const declarationSchema = Joi.object({
  snapshot: Joi.object().required(),
  authorisedSignatory: Joi.string().trim().min(1).max(200).required(),
  authorisedEmail: Joi.string().trim().email().allow("", null),
  version: Joi.string().trim().min(1).max(50).required()
}).unknown(false);

const proofUploadMetadataSchema = Joi.object({
  orgId: Joi.any(),
  reviewNotes: Joi.any()
}).unknown(false);

const completionSchema = Joi.object({
  completionDate: Joi.date().iso().required()
}).unknown(false);

const commentSchema = Joi.object({
  comment: restrictedFreeText.min(1).max(2000).required()
}).unknown(false);

const ITEM_METADATA_MAP = Object.freeze({
  EPF: {
    category: "Labour Compliance",
    actOrRule: "Employees' Provident Funds and Miscellaneous Provisions Act",
    periodicity: "Monthly",
    activityDescription:
      "Upload the monthly EPF challan or payment proof for the selected period. The document should clearly identify the vendor, filing period, and payment or reference details, and it must be readable. If EPF is not applicable for this period, use the Not Applicable option and provide a clear reason.",
    consequence: "Delayed or incorrect EPF filing can trigger statutory penalties and compliance follow-up."
  },
  ESIC: {
    category: "Labour Compliance",
    actOrRule: "Employees' State Insurance Act",
    periodicity: "Monthly",
    activityDescription:
      "Upload the monthly ESIC contribution or payment proof for the selected period. Ensure the proof corresponds to the selected month and vendor. If no ESIC-covered employees were deployed for the period, submit a Not Applicable reason for compliance review.",
    consequence: "Missing ESIC proof may block compliance acceptance for the month."
  },
  PT: {
    category: "State Tax Compliance",
    actOrRule: "Professional Tax rules",
    periodicity: "Monthly",
    activityDescription:
      "Upload the professional tax return, challan, or payment proof applicable to the selected state and period. Ensure the period and vendor details are clearly visible on the document.",
    consequence: "Professional tax gaps can trigger corrective filing requests."
  },
  LWF: {
    category: "Labour Compliance",
    actOrRule: "Applicable Labour Welfare Fund rules",
    periodicity: "HalfYearly",
    activityDescription:
      "Upload the Labour Welfare Fund proof required for the applicable period and state. If the filing is not applicable to this vendor for the selected period, provide a clear Not Applicable reason for review.",
    consequence: "Missing LWF support can trigger deficiency review."
  },
  CLRA: {
    category: "Labour Compliance",
    actOrRule: "Contract Labour (Regulation and Abolition) Act",
    periodicity: "Monthly",
    activityDescription:
      "Upload the applicable contract labour compliance proof, licence support, register, or return for the selected period if required. If not applicable, provide a clear reason so compliance can review the exception.",
    consequence: "Missing CLRA records can trigger site-level corrective actions."
  },
  POSH: {
    category: "POSH",
    actOrRule: "Prevention of Sexual Harassment Act",
    periodicity: "Annual",
    activityDescription:
      "Upload the POSH compliance document required for the configured period. If the filing is not applicable in the selected period, provide a clear reason for compliance review.",
    consequence: "Missing POSH evidence can escalate to compliance deficiency."
  }
});

function sanitizeSubmissionPayload(payload = {}) {
  const nextPayload = { ...payload };
  delete nextPayload.orgId;
  return nextPayload;
}

function monthStringForTimezone(timezone, now = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit"
  });
  const parts = formatter.formatToParts(now);
  const year = parts.find((part) => part.type === "year").value;
  const month = parts.find((part) => part.type === "month").value;
  return `${year}-${month}`;
}

function formatMonthLabel(month) {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return month || "";
  }

  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

function dueDateForMonth(month, dueDay, timezone) {
  const [year, monthNumber] = month.split("-").map(Number);
  const localDate = new Date(Date.UTC(year, monthNumber - 1, dueDay, 0, 0, 0));
  const localized = new Date(localDate.toLocaleString("en-US", { timeZone: timezone }));
  const utcOffsetMs = localDate.getTime() - localized.getTime();
  return new Date(localDate.getTime() + utcOffsetMs);
}

function deriveSubmissionItems(vendor, settings) {
  const defaults = settings.defaultComplianceItems || ["EPF", "ESIC"];

  return defaults
    .filter((itemKey) => {
      const vendorFlag = ITEM_KEY_TO_VENDOR_FLAG[itemKey];
      if (!vendorFlag) {
        return false;
      }

      return vendor.applicableCompliances?.[vendorFlag] === true;
    })
    .map((itemKey) => ({
      itemKey,
      itemLabel: itemKey,
      applicable: true,
      status: "Pending",
      reviewStatus: "Pending",
      naApprovalStatus: "Pending"
    }));
}

function buildSubmissionSnapshot(submission) {
  return {
    _id: submission._id,
    orgId: submission.orgId,
    vendorId: submission.vendorId,
    month: submission.month,
    dueDate: submission.dueDate,
    overallStatus: submission.overallStatus,
    items: submission.items,
    declaration: submission.declaration,
    reviewedBy: submission.reviewedBy,
    reviewedAt: submission.reviewedAt,
    reviewNotes: submission.reviewNotes,
    submittedBy: submission.submittedBy,
    submittedAt: submission.submittedAt
  };
}

function sanitizeDocumentSummary(document) {
  if (!document) {
    return null;
  }

  const payload =
    typeof document.toJSON === "function"
      ? document.toJSON()
      : {
          ...document
        };

  delete payload.s3Key;
  delete payload.s3QuarantineKey;
  return payload;
}

function buildItemMetadata(item) {
  const defaults = ITEM_METADATA_MAP[item.itemKey] || {};
  return {
    activityName: item.activityName || item.itemLabel || item.itemKey,
    activityDescription: item.activityDescription || defaults.activityDescription || null,
    category: item.category || defaults.category || "Other",
    actOrRule: item.actOrRule || defaults.actOrRule || "Not specified",
    periodicity: item.periodicity || defaults.periodicity || "As configured",
    consequence: item.consequence || defaults.consequence || "Compliance review required if filing is incomplete."
  };
}

function buildUniqueIdentifier(submission, item) {
  if (item.uniqueIdentifierNumber) {
    return item.uniqueIdentifierNumber;
  }

  const normalizedMonth = (submission.month || "").replace("-", "");
  const vendorId = submission.vendorId?.toString?.() || String(submission.vendorId || "");
  const shortVendorId = vendorId.slice(-6).toUpperCase();
  return `VT-${normalizedMonth}-${shortVendorId}-${item.itemKey}`;
}

async function loadItemContext(req, submissionId, itemKey) {
  const submission = await loadSubmission(req, submissionId);
  const item = submission.getItem(itemKey);

  if (!item) {
    throw createHttpError(404, "Compliance item not found");
  }

  const vendor = await loadVendorForOrg(req, submission.vendorId.toString());
  return { submission, item, vendor };
}

async function assertCanMutateSubmissionItem(req) {
  if (!["vendor_contact", "admin", "super_admin", "compliance_officer"].includes(req.user.role)) {
    throw createHttpError(403, "Insufficient permissions");
  }
}

async function loadUserSummary(userId) {
  if (!userId) {
    return null;
  }

  const user = await User.findById(userId);
  if (!user) {
    return null;
  }

  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role
  };
}

async function buildItemLocation(req, vendor) {
  if (!Array.isArray(vendor.siteIds) || vendor.siteIds.length === 0) {
    return "Not mapped";
  }

  const sites = await Site.find(
    buildOrgScopedQuery(req, {
      _id: { $in: vendor.siteIds }
    })
  ).lean();

  if (!sites.length) {
    return "Not mapped";
  }

  return sites.map((site) => site.name).join(", ");
}

async function buildSubmissionItemDetail(req, submission, item, vendor) {
  const currentDocument = item.documentId
    ? await Document.findOne(
        buildOrgScopedQuery(req, {
          _id: item.documentId,
          vendorId: submission.vendorId,
          isDeleted: false
        })
      )
    : null;

  const documentVersions = await Document.find(
    buildOrgScopedQuery(req, {
      vendorId: submission.vendorId,
      documentType: "ComplianceProof",
      documentSubType: item.itemKey,
      month: submission.month,
      isDeleted: false
    })
  )
    .sort({ versionNumber: -1, createdAt: -1 })
    .lean();

  const relatedDeficiencies = await Deficiency.find(
    buildOrgScopedQuery(req, {
      vendorId: submission.vendorId,
      month: submission.month,
      complianceItem: item.itemKey
    })
  )
    .sort({ createdAt: -1 })
    .lean();

  const [reviewedBy, naMarkedBy, naReviewedBy] = await Promise.all([
    loadUserSummary(item.reviewedBy),
    loadUserSummary(item.naMarkedBy),
    loadUserSummary(item.naReviewedBy)
  ]);

  const comments = await Promise.all(
    (item.comments || []).map(async (entry) => {
      const actor = await loadUserSummary(entry.actorId);
      return {
        actorId: entry.actorId || null,
        actorRole: entry.actorRole || actor?.role || null,
        actorName: actor?.name || actor?.email || null,
        comment: entry.comment,
        createdAt: entry.createdAt
      };
    })
  );

  const metadata = buildItemMetadata(item);

  return {
    submissionId: submission._id,
    vendorId: vendor._id,
    vendorName: vendor.vendorName,
    month: submission.month,
    monthLabel: formatMonthLabel(submission.month),
    dueDate: submission.dueDate,
    itemKey: item.itemKey,
    itemLabel: item.itemLabel || item.itemKey,
    uniqueIdentifierNumber: buildUniqueIdentifier(submission, item),
    location: await buildItemLocation(req, vendor),
    activityName: metadata.activityName,
    activityDescription: metadata.activityDescription,
    category: metadata.category,
    actOrRule: metadata.actOrRule,
    periodicity: metadata.periodicity,
    consequence: metadata.consequence,
    completionDate: item.completionDate || null,
    status: item.status,
    reviewStatus: item.reviewStatus,
    reviewNotes: item.reviewNotes || null,
    rejectionReason: item.rejectionReason || null,
    reviewedBy: item.reviewedBy || null,
    reviewedByName: reviewedBy?.name || reviewedBy?.email || null,
    reviewedAt: item.reviewedAt || null,
    naReason: item.naReason || null,
    naApprovalStatus: item.naApprovalStatus || null,
    naMarkedBy: item.naMarkedBy || null,
    naMarkedByName: naMarkedBy?.name || naMarkedBy?.email || null,
    naMarkedAt: item.naMarkedAt || null,
    naReviewedBy: item.naReviewedBy || null,
    naReviewedByName: naReviewedBy?.name || naReviewedBy?.email || null,
    naReviewedAt: item.naReviewedAt || null,
    currentDocument: sanitizeDocumentSummary(currentDocument),
    documentVersions: documentVersions.map((entry) => sanitizeDocumentSummary(entry)),
    relatedDeficiencies,
    comments
  };
}

function getSubmissionQuery(req, extra = {}) {
  const query = buildVendorScopedQuery(req, extra);
  if (req.user.role === "vendor_contact") {
    query.vendorId = req.user.vendorId;
  }
  return query;
}

function ensureObjectId(value, fieldName) {
  if (!/^[0-9a-fA-F]{24}$/.test(value)) {
    throw createHttpError(400, `${fieldName} must be a valid ObjectId`);
  }
}

function applyOverallStatusAutoTransition(submission) {
  if (submission.overallStatus === "Approved" || submission.overallStatus === "Rejected") {
    return;
  }

  const hasApprovedOrRejected = submission.items.some((item) => ["Approved", "Rejected"].includes(item.status));
  const hasSubmitted = submission.items.some((item) => item.status === "Submitted");
  const allApproved = submission.items.length > 0 && submission.items.every((item) => item.status === "Approved");
  const allSubmittedOrApproved =
    submission.items.length > 0 &&
    submission.items.every((item) => ["Submitted", "Approved", "NA"].includes(item.status)) &&
    submission.items.every((item) => item.status !== "NA" || item.naApprovalStatus === "Approved");
  const hasRejected = submission.items.some((item) => item.status === "Rejected");

  if (allApproved) {
    submission.overallStatus = "Submitted";
    return;
  }

  if (hasRejected) {
    submission.overallStatus = "Rejected";
    return;
  }

  if (allSubmittedOrApproved || hasApprovedOrRejected) {
    submission.overallStatus = "Submitted";
    return;
  }

  if (hasSubmitted) {
    submission.overallStatus = "In Progress";
    return;
  }

  submission.overallStatus = "Pending";
}

async function loadVendorForOrg(req, vendorId) {
  ensureObjectId(vendorId, "vendorId");
  const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: vendorId }));
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  return vendor;
}

async function loadSubmission(req, id, useLean = false) {
  ensureObjectId(id, "submission id");
  const query = getSubmissionQuery(req, { _id: id });
  const result = MonthlySubmission.findOne(query);
  const submission = useLean ? await result.lean() : await result;
  if (!submission) {
    throw createHttpError(404, "Submission not found");
  }
  return submission;
}

async function loadOrgSettings(req) {
  let settings = await OrgSettings.findOne(buildOrgScopedQuery(req, {}));

  if (!settings) {
    settings = {
      defaultComplianceItems: ["EPF", "ESIC"],
      monthlyComplianceDueDay: 15,
      timezone: "Asia/Kolkata"
    };
  }

  return settings;
}

const getPendingSubmissions = asyncHandler(async (req, res) => {
  const query = buildOrgScopedQuery(req, {
    overallStatus: { $in: ["Pending", "In Progress", "Submitted", "Rejected"] }
  });

  const submissions = await MonthlySubmission.find(query).sort({ dueDate: 1 }).lean();
  res.status(200).json({
    success: true,
    data: submissions,
    message: "Pending submissions fetched successfully"
  });
});

const generateSubmissions = asyncHandler(async (req, res) => {
  const settings = await loadOrgSettings(req);
  const month = monthStringForTimezone(settings.timezone);
  const vendors = await Vendor.find(buildOrgScopedQuery(req, { status: "Active" })).lean();
  const createdSubmissions = [];

  for (const vendor of vendors) {
    const existing = await MonthlySubmission.findOne(
      buildOrgScopedQuery(req, {
        vendorId: vendor._id,
        month
      })
    );

    if (existing) {
      continue;
    }

    const submission = new MonthlySubmission({
      orgId: req.user.orgId,
      vendorId: vendor._id,
      month,
      dueDate: dueDateForMonth(month, settings.monthlyComplianceDueDay, settings.timezone),
      overallStatus: "Pending",
      items: deriveSubmissionItems(vendor, settings),
      declaration: {
        status: "Pending",
        documentId: null,
        snapshot: null
      }
    });

    await submission.save();
    createdSubmissions.push(submission);
  }

  await createAuditLog({
    req,
    action: "SUBMISSIONS_GENERATED",
    entityType: "MonthlySubmission",
    entityId: createdSubmissions[0]?._id || req.user._id,
    before: null,
    after: {
      month,
      count: createdSubmissions.length,
      submissionIds: createdSubmissions.map((entry) => entry._id)
    }
  });

  res.status(200).json({
    success: true,
    data: {
      month,
      createdCount: createdSubmissions.length,
      submissions: createdSubmissions.map((entry) => entry.toJSON())
    },
    message: "Submissions generated successfully"
  });
});

const listSubmissions = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["orgId", "vendorId", "month", "status", "page", "limit"]);
  const filterSchema = Joi.object({
    orgId: Joi.any(),
    vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
    month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
    status: Joi.string().valid("Pending", "In Progress", "Submitted", "Approved", "Rejected", "Overdue"),
    page: Joi.number().integer().min(1),
    limit: Joi.number().integer().min(1).max(100)
  }).unknown(false);
  const filters = validatePayload(filterSchema, sanitizeSubmissionPayload(req.query));
  const page = filters.page || 1;
  const limit = filters.limit || 10;

  const query = getSubmissionQuery(req, {});
  if (filters.vendorId && req.user.role !== "vendor_contact") {
    query.vendorId = filters.vendorId;
  }
  if (filters.month) {
    query.month = filters.month;
  }
  if (filters.status) {
    query.overallStatus = filters.status;
  }

  const [submissions, total] = await Promise.all([
    MonthlySubmission.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    MonthlySubmission.countDocuments(query)
  ]);
  const totalPages = Math.ceil(total / limit) || 1;

  res.status(200).json({
    success: true,
    data: submissions,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1
    },
    message: "Submissions fetched successfully"
  });
});

const createSubmission = asyncHandler(async (req, res) => {
  const payload = validatePayload(submissionCreateSchema, sanitizeSubmissionPayload(req.body));
  const vendor = await loadVendorForOrg(req, payload.vendorId);
  const existing = await MonthlySubmission.findOne(
    buildOrgScopedQuery(req, {
      vendorId: vendor._id,
      month: payload.month
    })
  );

  if (existing) {
    throw createHttpError(409, "Submission already exists for this vendor and month");
  }

  const settings = await loadOrgSettings(req);
  const submission = new MonthlySubmission({
    orgId: req.user.orgId,
    vendorId: vendor._id,
    month: payload.month,
    dueDate: dueDateForMonth(payload.month, settings.monthlyComplianceDueDay, settings.timezone),
    overallStatus: "Pending",
    items: deriveSubmissionItems(vendor, settings),
    declaration: {
      status: "Pending",
      documentId: null,
      snapshot: null
    }
  });

  await submission.save();
  await createAuditLog({
    req,
    action: "SUBMISSION_CREATED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before: null,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(201).json({
    success: true,
    data: submission.toJSON(),
    message: "Submission created successfully"
  });
});

const getSubmissionById = asyncHandler(async (req, res) => {
  const submission = await loadSubmission(req, req.params.id, true);
  res.status(200).json({
    success: true,
    data: submission,
    message: "Submission fetched successfully"
  });
});

const getSubmissionItemDetail = asyncHandler(async (req, res) => {
  const { submission, item, vendor } = await loadItemContext(req, req.params.id, req.params.itemKey);
  const detail = await buildSubmissionItemDetail(req, submission, item, vendor);

  res.status(200).json({
    success: true,
    data: detail,
    message: "Submission item detail fetched successfully"
  });
});

const updateSubmissionItem = asyncHandler(async (req, res) => {
  const payload = validatePayload(itemUpdateSchema, sanitizeSubmissionPayload(req.body));
  const submission = await loadSubmission(req, req.params.id);
  const item = submission.getItem(req.params.itemKey);

  if (!item) {
    throw createHttpError(404, "Compliance item not found");
  }

  const before = buildSubmissionSnapshot(submission.toObject());

  if ((payload.status === "Rejected" || payload.reviewStatus === "Rejected") && !payload.rejectionReason) {
    throw createHttpError(400, "rejectionReason is required when rejecting an item");
  }

  if (payload.status) {
    item.status = payload.status;
  }

  if (payload.reviewStatus) {
    item.reviewStatus = payload.reviewStatus;
    if (["Approved", "Rejected"].includes(payload.reviewStatus)) {
      item.reviewedBy = req.user._id;
      item.reviewedAt = new Date();
      item.status = payload.reviewStatus === "Approved" ? "Approved" : "Rejected";
    }
  }

  if (payload.reviewNotes !== undefined) {
    item.reviewNotes = payload.reviewNotes;
  }

  if (payload.rejectionReason !== undefined) {
    item.rejectionReason = payload.rejectionReason;
  }

  applyOverallStatusAutoTransition(submission);
  await submission.save();

  await createAuditLog({
    req,
    action: "SUBMISSION_ITEM_UPDATED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(200).json({
    success: true,
    data: submission.toJSON(),
    message: "Submission item updated successfully"
  });
});

const markSubmissionItemNa = asyncHandler(async (req, res) => {
  const payload = validatePayload(naSchema, sanitizeSubmissionPayload(req.body));
  const submission = await loadSubmission(req, req.params.id);
  const item = submission.getItem(req.params.itemKey);

  if (!item) {
    throw createHttpError(404, "Compliance item not found");
  }

  const before = buildSubmissionSnapshot(submission.toObject());
  item.status = "NA";
  item.naReason = payload.naReason;
  item.naApprovalStatus = "Pending";
  item.naMarkedBy = req.user._id;
  item.naMarkedAt = new Date();
  item.naReviewedBy = null;
  item.naReviewedAt = null;

  applyOverallStatusAutoTransition(submission);
  await submission.save();

  await createAuditLog({
    req,
    action: "SUBMISSION_ITEM_NA_MARKED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(200).json({
    success: true,
    data: submission.toJSON(),
    message: "Submission item marked as NA"
  });
});

const updateSubmissionItemCompletion = asyncHandler(async (req, res) => {
  await assertCanMutateSubmissionItem(req);
  const payload = validatePayload(completionSchema, sanitizeSubmissionPayload(req.body));
  const { submission, item } = await loadItemContext(req, req.params.id, req.params.itemKey);
  const before = buildSubmissionSnapshot(submission.toObject());

  item.completionDate = new Date(payload.completionDate);
  await submission.save();

  await createAuditLog({
    req,
    action: "SUBMISSION_ITEM_COMPLETION_UPDATED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(200).json({
    success: true,
    data: submission.toJSON(),
    message: "Submission item completion date updated successfully"
  });
});

const addSubmissionItemComment = asyncHandler(async (req, res) => {
  await assertCanMutateSubmissionItem(req);
  const payload = validatePayload(commentSchema, sanitizeSubmissionPayload(req.body));
  const { submission, item } = await loadItemContext(req, req.params.id, req.params.itemKey);
  const before = buildSubmissionSnapshot(submission.toObject());

  item.comments = item.comments || [];
  item.comments.push({
    actorId: req.user._id,
    actorRole: req.user.role,
    comment: payload.comment.trim(),
    createdAt: new Date()
  });

  await submission.save();

  await createAuditLog({
    req,
    action: "SUBMISSION_ITEM_COMMENT_ADDED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(201).json({
    success: true,
    data: submission.toJSON(),
    message: "Submission item comment added successfully"
  });
});

const reviewSubmissionItemNa = asyncHandler(async (req, res) => {
  const payload = validatePayload(naReviewSchema, sanitizeSubmissionPayload(req.body));
  const submission = await loadSubmission(req, req.params.id);
  const item = submission.getItem(req.params.itemKey);

  if (!item) {
    throw createHttpError(404, "Compliance item not found");
  }

  if (payload.approvalStatus === "Rejected" && !payload.reviewNotes && !payload.rejectionReason) {
    throw createHttpError(400, "reviewNotes or rejectionReason is required when rejecting NA");
  }

  const before = buildSubmissionSnapshot(submission.toObject());
  item.naApprovalStatus = payload.approvalStatus;
  item.naReviewedBy = req.user._id;
  item.naReviewedAt = new Date();

  if (payload.reviewNotes !== undefined) {
    item.reviewNotes = payload.reviewNotes;
  }

  if (payload.rejectionReason !== undefined) {
    item.rejectionReason = payload.rejectionReason;
  }

  if (payload.approvalStatus === "Rejected") {
    item.status = "Pending";
  }

  applyOverallStatusAutoTransition(submission);
  await submission.save();

  await createAuditLog({
    req,
    action: "SUBMISSION_ITEM_NA_REVIEWED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(200).json({
    success: true,
    data: submission.toJSON(),
    message: "Submission NA review saved"
  });
});

const reviewSubmission = asyncHandler(async (req, res) => {
  const payload = validatePayload(submissionReviewSchema, sanitizeSubmissionPayload(req.body));
  const submission = await loadSubmission(req, req.params.id);
  const before = buildSubmissionSnapshot(submission.toObject());

  submission.overallStatus = payload.overallStatus;
  submission.reviewNotes = payload.reviewNotes || null;
  submission.reviewedBy = req.user._id;
  submission.reviewedAt = new Date();
  await submission.save();

  await createAuditLog({
    req,
    action: "SUBMISSION_REVIEWED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(200).json({
    success: true,
    data: submission.toJSON(),
    message: "Submission reviewed successfully"
  });
});

const submitDeclaration = asyncHandler(async (req, res) => {
  const payload = validatePayload(declarationSchema, sanitizeSubmissionPayload(req.body));
  const submission = await loadSubmission(req, req.params.id);

  if (submission.declaration?.snapshot) {
    throw createHttpError(409, "Declaration snapshot already submitted and cannot be overwritten");
  }

  const before = buildSubmissionSnapshot(submission.toObject());
  submission.declaration = {
    ...submission.declaration,
    status: "Submitted",
    documentId: submission.declaration?.documentId || null,
    snapshot: payload.snapshot,
    version: payload.version,
    submittedAt: new Date(),
    submittedBy: req.user._id,
    authorisedSignatory: payload.authorisedSignatory,
    authorisedEmail: payload.authorisedEmail || null,
    ipAddress: req.ip || req.socket?.remoteAddress || null
  };

  if (submission.overallStatus === "Pending") {
    submission.overallStatus = "In Progress";
  }

  await submission.save();

  await createAuditLog({
    req,
    action: "DECLARATION_SUBMITTED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(200).json({
    success: true,
    data: submission.toJSON(),
    message: "Declaration submitted successfully"
  });
});

const uploadSubmissionProof = asyncHandler(async (req, res) => {
  validatePayload(proofUploadMetadataSchema, sanitizeSubmissionPayload(req.body));
  const submission = await loadSubmission(req, req.params.id);
  const item = submission.getItem(req.params.itemKey);

  if (!item || item.applicable === false) {
    throw createHttpError(404, "Compliance item not found");
  }

  const before = buildSubmissionSnapshot(submission.toObject());
  const document = await createVersionedDocument({
    req,
    file: req.file,
    vendorId: submission.vendorId,
    documentType: "ComplianceProof",
    documentSubType: req.params.itemKey,
    month: submission.month
  });

  await attachProofDocumentToSubmission({
    submission,
    itemKey: req.params.itemKey,
    documentId: document._id
  });

  applyOverallStatusAutoTransition(submission);
  await submission.save();

  await createAuditLog({
    req,
    action: "DOCUMENT_UPLOADED",
    entityType: "Document",
    entityId: document._id,
    before: null,
    after: {
      _id: document._id,
      orgId: document.orgId,
      vendorId: document.vendorId,
      documentType: document.documentType,
      documentSubType: document.documentSubType,
      month: document.month,
      scanStatus: document.scanStatus,
      versionNumber: document.versionNumber
    }
  });

  await createAuditLog({
    req,
    action: "SUBMISSION_PROOF_UPLOADED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before,
    after: buildSubmissionSnapshot(submission.toObject())
  });

  res.status(201).json({
    success: true,
    data: {
      submission: submission.toJSON(),
      document: document.toJSON()
    },
    message: "Submission proof uploaded successfully"
  });
});

module.exports = {
  getPendingSubmissions,
  generateSubmissions,
  listSubmissions,
  createSubmission,
  getSubmissionById,
  getSubmissionItemDetail,
  updateSubmissionItem,
  markSubmissionItemNa,
  updateSubmissionItemCompletion,
  addSubmissionItemComment,
  reviewSubmissionItemNa,
  reviewSubmission,
  submitDeclaration,
  uploadSubmissionProof,
  monthStringForTimezone,
  dueDateForMonth,
  deriveSubmissionItems,
  formatMonthLabel
};
