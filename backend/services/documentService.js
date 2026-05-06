const { Document, Vendor } = require("../models");
const env = require("../config/env");
const storageService = require("./storageService");
const scanService = require("./scanService");
const createHttpError = require("../utils/httpError");

const allowedMimeTypes = new Set(["application/pdf", "image/jpeg", "image/png"]);
const maxUploadSizeBytes = env.MAX_UPLOAD_BYTES;

function sanitizeFilename(fileName) {
  const cleaned = String(fileName || "file")
    .replace(/[/\\]/g, "-")
    .replace(/\0/g, "")
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, "")
    .trim()
    .slice(0, 200);

  return cleaned || "file";
}

async function validateUploadedFile(file) {
  if (!file) {
    throw createHttpError(400, "File is required");
  }

  if (!file.buffer || file.buffer.length === 0) {
    throw createHttpError(400, "Empty files are not allowed");
  }

  if (file.size > maxUploadSizeBytes) {
    throw createHttpError(400, "File exceeds maximum allowed size");
  }

  if (!allowedMimeTypes.has(file.mimetype)) {
    throw createHttpError(400, "Unsupported file type");
  }

  const detected = detectFileTypeFromBuffer(file.buffer);
  if (!detected || !allowedMimeTypes.has(detected.mime) || detected.mime !== file.mimetype) {
    throw createHttpError(400, "Uploaded file content does not match the declared MIME type");
  }

  return {
    mimeType: detected.mime,
    extension: detected.ext,
    fileName: sanitizeFilename(file.originalname)
  };
}

function detectFileTypeFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return null;
  }

  const header = buffer.subarray(0, 12);

  if (header.subarray(0, 4).toString("utf8") === "%PDF") {
    return { mime: "application/pdf", ext: "pdf" };
  }

  if (
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }

  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }

  return null;
}

async function ensureVendorInOrg(req, vendorId) {
  const vendor = await Vendor.findOne({
    _id: vendorId,
    orgId: req.user.orgId
  });

  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  return vendor;
}

async function findCurrentVersion({ orgId, vendorId, documentSubType, month }) {
  return Document.findOne({
    orgId,
    vendorId,
    documentSubType,
    month: month || null,
    isCurrentVersion: true
  });
}

async function createVersionedDocument({
  req,
  file,
  vendorId,
  documentType,
  documentSubType,
  month = null,
  expiryDate = null
}) {
  await ensureVendorInOrg(req, vendorId);

  const validatedFile = await validateUploadedFile(file);
  const uploadResult = await storageService.uploadToQuarantine({
    buffer: file.buffer,
    fileName: validatedFile.fileName,
    mimeType: validatedFile.mimeType
  });

  const previousVersion = await findCurrentVersion({
    orgId: req.user.orgId,
    vendorId,
    documentSubType,
    month
  });

  if (previousVersion) {
    previousVersion.isCurrentVersion = false;
    await previousVersion.save();
  }

  const document = new Document({
    orgId: req.user.orgId,
    vendorId,
    documentType,
    documentSubType,
    month: month || null,
    fileName: validatedFile.fileName,
    s3Key: null,
    s3QuarantineKey: uploadResult.key,
    mimeType: validatedFile.mimeType,
    fileSizeBytes: file.size,
    uploadedBy: req.user._id,
    scanStatus: "PendingScan",
    expiryDate,
    versionNumber: previousVersion ? previousVersion.versionNumber + 1 : 1,
    isCurrentVersion: true,
    supersedesDocumentId: previousVersion ? previousVersion._id : null
  });

  await document.save();
  await scanService.queueDocumentScan(document);
  await scanService.applyMockScanResultIfConfigured(document);

  return document;
}

async function generateDocumentUrl(document, expiresInSeconds = 900) {
  if (document.scanStatus !== "Clean" || !document.s3Key) {
    throw createHttpError(403, "File scan pending or failed");
  }

  return storageService.generateSignedUrl({
    key: document.s3Key,
    fileName: document.fileName,
    expiresInSeconds
  });
}

async function getVersionLineage(document, includeDeleted = false) {
  const query = {
    orgId: document.orgId,
    vendorId: document.vendorId,
    documentSubType: document.documentSubType,
    month: document.month || null
  };

  if (!includeDeleted) {
    query.isDeleted = false;
  }

  return Document.find(query).sort({ versionNumber: 1 }).lean();
}

async function attachProofDocumentToSubmission({ submission, itemKey, documentId }) {
  const item = submission.getItem(itemKey);
  if (!item) {
    throw createHttpError(404, "Compliance item not found");
  }

  item.documentId = documentId;
  item.status = "Submitted";
  item.reviewStatus = "Pending";
  item.rejectionReason = null;
  await submission.save();
  return submission;
}

module.exports = {
  sanitizeFilename,
  detectFileTypeFromBuffer,
  validateUploadedFile,
  createVersionedDocument,
  generateDocumentUrl,
  getVersionLineage,
  attachProofDocumentToSubmission,
  maxUploadSizeBytes,
  allowedMimeTypes
};
