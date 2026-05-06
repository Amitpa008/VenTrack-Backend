const archiver = require("archiver");
const { PassThrough } = require("node:stream");

const { Vendor, MonthlySubmission, Document, Deficiency, AuditLog, User } = require("../models");
const storageService = require("./storageService");
const createHttpError = require("../utils/httpError");

const MAX_DOCUMENT_COUNT = 50;
const MAX_TOTAL_DOCUMENT_BYTES = 100 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Map([
  ["application/pdf", "pdf"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"]
]);

function sanitizeEntrySegment(value) {
  return String(value || "")
    .replace(/\.\./g, "")
    .replace(/[/\\\0]/g, "-")
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 80) || "file";
}

function safeJson(value) {
  return JSON.stringify(value, null, 2);
}

function createArchive() {
  return archiver("zip", { zlib: { level: 0 } });
}

function appendTextFile(archive, entryName, contents) {
  archive.append(Buffer.from(contents, "utf8"), { name: entryName, store: true });
}

function buildUserMap(users) {
  const map = new Map();
  users.forEach((user) => {
    map.set(user._id.toString(), {
      _id: user._id,
      name: user.name,
      email: user.email
    });
  });
  return map;
}

function summarizeSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return null;
  }

  return {
    keys: Object.keys(snapshot),
    value: snapshot
  };
}

function buildDocumentEntryName(document, index) {
  const extension = ALLOWED_MIME_TYPES.get(document.mimeType);
  const subtype = sanitizeEntrySegment(document.documentSubType || document.documentType || "document");
  const month = sanitizeEntrySegment(document.month || "nomonth");
  return `documents/proof-${String(index).padStart(3, "0")}-${subtype}-${month}.${extension}`;
}

function buildDeclarationEntryName(document) {
  const extension = ALLOWED_MIME_TYPES.get(document.mimeType);
  return `documents/declaration-${sanitizeEntrySegment(document.month || "nomonth")}.${extension}`;
}

function buildPackFileName(vendorId, month) {
  return `evidence-pack-${sanitizeEntrySegment(vendorId)}-${sanitizeEntrySegment(month)}.zip`;
}

async function loadEvidencePackData(orgId, vendorId, month) {
  const vendor = await Vendor.findOne({ _id: vendorId, orgId }).lean();
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  const submission = await MonthlySubmission.findOne({ orgId, vendorId, month }).lean();
  if (!submission) {
    throw createHttpError(404, "Submission not found for the selected vendor and month");
  }

  const [documents, deficiencies, auditLogs, users] = await Promise.all([
    Document.find({
      orgId,
      vendorId,
      month,
      documentType: "ComplianceProof",
      isCurrentVersion: true,
      isDeleted: false,
      scanStatus: "Clean"
    }).lean(),
    Deficiency.find({
      orgId,
      vendorId,
      month
    }).lean(),
    AuditLog.find({
      orgId
    }).sort({ timestamp: 1 }).lean(),
    User.find({ orgId, isActive: true }).lean()
  ]);

  return {
    vendor,
    submission,
    documents,
    deficiencies,
    auditLogs,
    users
  };
}

function filterAuditTimeline({ auditLogs, submissionId, vendorId, month, deficiencyIds, documentIds }) {
  const deficiencySet = new Set(deficiencyIds.map(String));
  const documentSet = new Set(documentIds.map(String));

  return auditLogs.filter((entry) => {
    if (entry.entityType === "MonthlySubmission" && String(entry.entityId) === String(submissionId)) {
      return true;
    }

    if (entry.entityType === "Deficiency" && deficiencySet.has(String(entry.entityId))) {
      return true;
    }

    if (entry.entityType === "Document" && documentSet.has(String(entry.entityId))) {
      return true;
    }

    const relatedMonth = entry.after?.month || entry.before?.month || null;
    const relatedVendorId = entry.after?.vendorId || entry.before?.vendorId || null;

    return relatedMonth === month && relatedVendorId && String(relatedVendorId) === String(vendorId);
  });
}

function buildEvidenceSummary({ vendor, submission, declarationDocument, notes, generatedAt, generatedBy }) {
  const itemSummary = (submission.items || []).map((item) => ({
    itemKey: item.itemKey,
    itemLabel: item.itemLabel,
    status: item.status,
    reviewStatus: item.reviewStatus,
    reviewedBy: item.reviewedBy || null,
    reviewedAt: item.reviewedAt || null,
    rejectionReason: item.rejectionReason || null
  }));

  const naSummary = (submission.items || [])
    .filter((item) => item.status === "NA" || item.naReason || item.naMarkedBy || item.naReviewedBy)
    .map((item) => ({
      itemKey: item.itemKey,
      naReason: item.naReason || null,
      naApprovalStatus: item.naApprovalStatus || null,
      naMarkedBy: item.naMarkedBy || null,
      naMarkedAt: item.naMarkedAt || null,
      naReviewedBy: item.naReviewedBy || null,
      naReviewedAt: item.naReviewedAt || null
    }));

  const declarationSummary = {
    status: submission.declaration?.status || "Pending",
    authorisedSignatory: submission.declaration?.authorisedSignatory || null,
    authorisedEmail: submission.declaration?.authorisedEmail || null,
    submittedAt: submission.declaration?.submittedAt || null,
    submittedBy: submission.declaration?.submittedBy || null,
    version: submission.declaration?.version || null,
    snapshotSummary: summarizeSnapshot(submission.declaration?.snapshot),
    declarationDocumentIncluded: Boolean(declarationDocument)
  };

  const lines = [
    "Evidence Pack Summary",
    `generatedAt: ${generatedAt.toISOString()}`,
    `generatedBy: ${generatedBy.name} <${generatedBy.email}>`,
    `vendorName: ${vendor.vendorName}`,
    `vendorId: ${vendor._id}`,
    `month: ${submission.month}`,
    "",
    "notes:"
  ];

  if (notes.length === 0) {
    lines.push("- none");
  } else {
    notes.forEach((note) => lines.push(`- ${note}`));
  }

  return {
    coverText: `${lines.join("\n")}\n`,
    itemSummary,
    naSummary,
    declarationSummary
  };
}

async function streamEvidencePack({ req, res, vendorId, month }) {
  const { vendor, submission, documents, deficiencies, auditLogs, users } = await loadEvidencePackData(
    req.user.orgId,
    vendorId,
    month
  );
  const archive = createArchive();
  const passThrough = new PassThrough();
  const notes = [];
  const userMap = buildUserMap(users);
  const generatedAt = new Date();
  const generatedBy = userMap.get(req.user._id.toString()) || {
    _id: req.user._id,
    name: req.user.name || "Unknown User",
    email: req.user.email || "unknown@example.com"
  };

  let declarationDocument = null;
  if (submission.declaration?.documentId) {
    declarationDocument = await Document.findOne({
      _id: submission.declaration.documentId,
      orgId: req.user.orgId,
      vendorId,
      isDeleted: false,
      scanStatus: "Clean"
    }).lean();

    if (!declarationDocument) {
      notes.push("Declaration document was referenced but was not clean/readable, so it was not included.");
    }
  } else {
    notes.push("Declaration document was not available for this submission.");
  }

  const includedDocumentIds = [];
  let includedDocumentCount = 0;
  let includedDocumentBytes = 0;

  const itemStatusSummary = (submission.items || []).map((item) => ({
    itemKey: item.itemKey,
    itemLabel: item.itemLabel,
    status: item.status,
    reviewStatus: item.reviewStatus,
    reviewedBy: item.reviewedBy ? userMap.get(item.reviewedBy.toString()) || { _id: item.reviewedBy } : null,
    reviewedAt: item.reviewedAt || null,
    rejectionReason: item.rejectionReason || null
  }));

  const naSummary = (submission.items || [])
    .filter((item) => item.status === "NA" || item.naReason || item.naMarkedBy || item.naReviewedBy)
    .map((item) => ({
      itemKey: item.itemKey,
      naReason: item.naReason || null,
      naApprovalStatus: item.naApprovalStatus || null,
      naMarkedBy: item.naMarkedBy ? userMap.get(item.naMarkedBy.toString()) || { _id: item.naMarkedBy } : null,
      naMarkedAt: item.naMarkedAt || null,
      naReviewedBy: item.naReviewedBy ? userMap.get(item.naReviewedBy.toString()) || { _id: item.naReviewedBy } : null,
      naReviewedAt: item.naReviewedAt || null
    }));

  const declarationSummary = {
    status: submission.declaration?.status || "Pending",
    authorisedSignatory: submission.declaration?.authorisedSignatory || null,
    authorisedEmail: submission.declaration?.authorisedEmail || null,
    submittedAt: submission.declaration?.submittedAt || null,
    submittedBy: submission.declaration?.submittedBy
      ? userMap.get(submission.declaration.submittedBy.toString()) || { _id: submission.declaration.submittedBy }
      : null,
    version: submission.declaration?.version || null,
    snapshotSummary: summarizeSnapshot(submission.declaration?.snapshot),
    declarationDocumentIncluded: Boolean(declarationDocument)
  };

  const deficiencyTimeline = deficiencies.map((entry) => ({
    deficiencyId: entry._id,
    deficiencyType: entry.deficiencyType,
    severity: entry.severity,
    status: entry.status,
    description: entry.description,
    timeline: (entry.timeline || []).map((event) => ({
      actorId: event.actorId || null,
      actorRole: event.actorRole || null,
      action: event.action,
      comment: event.comment || null,
      fileId: event.fileId || null,
      newStatus: event.newStatus || null,
      createdAt: event.createdAt || null
    }))
  }));

  for (const document of documents) {
    if (!ALLOWED_MIME_TYPES.has(document.mimeType)) {
      notes.push(`Skipped document ${document._id} because its MIME type is not allowed.`);
      continue;
    }

    if (includedDocumentCount >= MAX_DOCUMENT_COUNT) {
      notes.push("Document count limit reached. Extra documents were skipped.");
      break;
    }

    if (includedDocumentBytes + document.fileSizeBytes > MAX_TOTAL_DOCUMENT_BYTES) {
      notes.push("Document total-size limit reached. Extra documents were skipped.");
      break;
    }

    try {
      const buffer = await storageService.readObjectBuffer({ key: document.s3Key });
      archive.append(buffer, {
        name: buildDocumentEntryName(document, includedDocumentCount + 1),
        store: true
      });
      includedDocumentIds.push(document._id);
      includedDocumentCount += 1;
      includedDocumentBytes += document.fileSizeBytes;
    } catch (error) {
      notes.push(`Could not read clean document ${document._id}; it was skipped.`);
    }
  }

  if (declarationDocument && ALLOWED_MIME_TYPES.has(declarationDocument.mimeType)) {
    try {
      const declarationBuffer = await storageService.readObjectBuffer({ key: declarationDocument.s3Key });
      if (includedDocumentCount < MAX_DOCUMENT_COUNT && includedDocumentBytes + declarationDocument.fileSizeBytes <= MAX_TOTAL_DOCUMENT_BYTES) {
        archive.append(declarationBuffer, {
          name: buildDeclarationEntryName(declarationDocument),
          store: true
        });
        includedDocumentIds.push(declarationDocument._id);
        includedDocumentCount += 1;
        includedDocumentBytes += declarationDocument.fileSizeBytes;
      } else {
        notes.push("Declaration document was skipped because pack size/count limits were already reached.");
      }
    } catch (error) {
      notes.push("Declaration document was clean but unreadable from storage, so it was skipped.");
    }
  } else if (submission.declaration?.documentId && declarationDocument && !ALLOWED_MIME_TYPES.has(declarationDocument.mimeType)) {
    notes.push("Declaration document was clean but had an unsupported MIME type, so it was skipped.");
  }

  const auditTimeline = filterAuditTimeline({
    auditLogs,
    submissionId: submission._id,
    vendorId: vendor._id,
    month,
    deficiencyIds: deficiencies.map((entry) => entry._id),
    documentIds: includedDocumentIds
  }).map((entry) => ({
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    actorId: entry.actorId || null,
    actorRole: entry.actorRole || null,
    timestamp: entry.timestamp || entry.createdAt || null
  }));

  const evidenceSummary = buildEvidenceSummary({
    vendor,
    submission,
    declarationDocument,
    notes,
    generatedAt,
    generatedBy
  });

  appendTextFile(archive, "summary/cover.txt", evidenceSummary.coverText);
  appendTextFile(archive, "summary/item-status-summary.json", safeJson(itemStatusSummary));
  appendTextFile(archive, "summary/declaration-summary.json", safeJson(declarationSummary));
  appendTextFile(archive, "summary/na-summary.json", safeJson(naSummary));
  appendTextFile(archive, "summary/deficiencies.json", safeJson(deficiencyTimeline));

  appendTextFile(archive, "summary/audit-timeline.json", safeJson(auditTimeline));
  appendTextFile(
    archive,
    "summary/pack-metadata.json",
    safeJson({
      generatedAt,
      generatedBy: {
        _id: generatedBy._id,
        name: generatedBy.name,
        email: generatedBy.email
      },
      vendorName: vendor.vendorName,
      vendorId: vendor._id,
      month,
      includedDocumentCount,
      includedDocumentBytes,
      notes
    })
  );

  if (notes.length > 0) {
    appendTextFile(archive, "summary/notes.txt", `${notes.join("\n")}\n`);
  }

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${buildPackFileName(vendor._id, month)}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");

  archive.on("error", (error) => {
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        message: "Internal server error"
      });
    } else {
      res.destroy(error);
    }
  });

  archive.pipe(passThrough);
  passThrough.pipe(res);
  await archive.finalize();

  return {
    vendor,
    submission,
    notes,
    includedDocumentCount,
    includedDocumentBytes
  };
}

module.exports = {
  streamEvidencePack,
  buildPackFileName,
  sanitizeEntrySegment,
  MAX_DOCUMENT_COUNT,
  MAX_TOTAL_DOCUMENT_BYTES
};
