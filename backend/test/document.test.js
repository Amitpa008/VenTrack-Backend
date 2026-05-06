const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const { privateKey } = require("./testEnv");
const app = require("../app");
const scanService = require("../services/scanService");
const storageService = require("../services/storageService");
const { User, Vendor, Document, MonthlySubmission, AuditLog, Organisation } = require("../models");

const originalMethods = {
  userFindById: User.findById,
  vendorFindOne: Vendor.findOne,
  documentFind: Document.find,
  documentCountDocuments: Document.countDocuments,
  documentFindOne: Document.findOne,
  documentSave: Document.prototype.save,
  submissionFindOne: MonthlySubmission.findOne,
  submissionSave: MonthlySubmission.prototype.save,
  auditCreate: AuditLog.create
};

const state = {
  users: [],
  vendors: [],
  documents: [],
  submissions: [],
  auditLogs: []
};

function pdfBuffer() {
  return Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF", "utf8");
}

function pngBuffer() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
}

function jpegBuffer() {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
}

function toPlain(value) {
  if (!value) {
    return value;
  }
  if (typeof value.toObject === "function") {
    return value.toObject();
  }
  return { ...value };
}

function cloneArray(values) {
  return values.map((value) => toPlain(value));
}

function compareValues(actual, expected) {
  if (expected instanceof RegExp) {
    return expected.test(actual || "");
  }

  const isPlainObject =
    expected &&
    typeof expected === "object" &&
    !Array.isArray(expected) &&
    Object.getPrototypeOf(expected) === Object.prototype;

  if (isPlainObject) {
    if ("$in" in expected) {
      const actualValues = Array.isArray(actual) ? actual.map(String) : [String(actual)];
      return expected.$in.map(String).some((candidate) => actualValues.includes(candidate));
    }
    if ("$lte" in expected) {
      return actual <= expected.$lte;
    }
    return false;
  }

  if (Array.isArray(actual)) {
    return actual.map(String).includes(String(expected));
  }

  if (actual && typeof actual.toString === "function" && expected && typeof expected.toString === "function") {
    return actual.toString() === expected.toString();
  }

  return actual === expected;
}

function matchesFilter(doc, filter) {
  if (!filter) {
    return true;
  }

  return Object.entries(filter).every(([key, value]) => {
    if (key === "$or") {
      return value.some((entry) => matchesFilter(doc, entry));
    }
    return compareValues(doc[key], value);
  });
}

function createLeanQuery(items) {
  let working = [...items];
  return {
    sort(sortDefinition) {
      const [[field, direction]] = Object.entries(sortDefinition);
      working = [...working].sort((left, right) => {
        const leftValue = left[field] instanceof Date ? left[field].getTime() : left[field];
        const rightValue = right[field] instanceof Date ? right[field].getTime() : right[field];
        if (leftValue === rightValue) {
          return 0;
        }
        return leftValue > rightValue ? direction : -direction;
      });
      return this;
    },
    skip(count) {
      working = working.slice(count);
      return this;
    },
    limit(count) {
      working = working.slice(0, count);
      return this;
    },
    lean: async () => cloneArray(working)
  };
}

function createSingleQuery(item) {
  return {
    lean: async () => (item ? toPlain(item) : null),
    then: (resolve, reject) => Promise.resolve(item).then(resolve, reject),
    catch: (reject) => Promise.resolve(item).catch(reject)
  };
}

function installMocks() {
  User.findById = async (id) => state.users.find((entry) => entry._id.toString() === id.toString()) || null;
  Vendor.findOne = (filter) => createSingleQuery(state.vendors.find((entry) => matchesFilter(entry, filter)) || null);
  Document.find = (filter) => createLeanQuery(state.documents.filter((entry) => matchesFilter(entry, filter)));
  Document.countDocuments = async (filter) => state.documents.filter((entry) => matchesFilter(entry, filter)).length;
  Document.findOne = (filter) => createSingleQuery(state.documents.find((entry) => matchesFilter(entry, filter)) || null);
  Document.prototype.save = async function saveDocument() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();
    const index = state.documents.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.documents.push(this);
    } else {
      state.documents[index] = this;
    }
    return this;
  };
  MonthlySubmission.findOne = (filter) => createSingleQuery(state.submissions.find((entry) => matchesFilter(entry, filter)) || null);
  MonthlySubmission.prototype.save = async function saveSubmission() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();
    const index = state.submissions.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.submissions.push(this);
    } else {
      state.submissions[index] = this;
    }
    return this;
  };
  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };
}

function restoreMocks() {
  User.findById = originalMethods.userFindById;
  Vendor.findOne = originalMethods.vendorFindOne;
  Document.find = originalMethods.documentFind;
  Document.countDocuments = originalMethods.documentCountDocuments;
  Document.findOne = originalMethods.documentFindOne;
  Document.prototype.save = originalMethods.documentSave;
  MonthlySubmission.findOne = originalMethods.submissionFindOne;
  MonthlySubmission.prototype.save = originalMethods.submissionSave;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
  state.vendors.length = 0;
  state.documents.length = 0;
  state.submissions.length = 0;
  state.auditLogs.length = 0;
  scanService.resetMockScanResults();
  storageService.resetStorageAdapter();
}

function createOrg(name = "Org") {
  return new Organisation({ name });
}

function createUserRecord(overrides = {}) {
  const org = overrides.org || createOrg("Primary Org");
  const user = new User({
    name: overrides.name || "Test User",
    email: overrides.email || `${new mongoose.Types.ObjectId()}@example.com`,
    passwordHash: "hashed",
    role: overrides.role || "admin",
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId || null,
    isActive: overrides.isActive ?? true
  });
  state.users.push(user);
  return user;
}

function createVendorRecord(overrides = {}) {
  const org = overrides.org || createOrg("Vendor Org");
  const vendor = new Vendor({
    orgId: overrides.orgId || org._id,
    vendorName: overrides.vendorName || "Vendor A",
    legalName: overrides.legalName || "Vendor A Private Limited",
    vendorType: overrides.vendorType || "Security",
    siteIds: [],
    status: overrides.status || "Active",
    applicableCompliances: overrides.applicableCompliances || {
      epf: true,
      esic: true,
      pt: false,
      lwf: false,
      clra: false,
      posh: false
    },
    riskScore: 0,
    riskLevel: "Low",
    manualCriticality: "None"
  });
  state.vendors.push(vendor);
  return vendor;
}

function createDocumentRecord(overrides = {}) {
  const org = overrides.org || createOrg("Doc Org");
  const document = new Document({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    documentType: overrides.documentType || "ComplianceProof",
    documentSubType: overrides.documentSubType || "EPF",
    month: overrides.month ?? "2026-05",
    fileName: overrides.fileName || "proof.pdf",
    s3Key: overrides.s3Key ?? null,
    s3QuarantineKey: overrides.s3QuarantineKey ?? "quarantine/mock-proof.pdf",
    mimeType: overrides.mimeType || "application/pdf",
    fileSizeBytes: overrides.fileSizeBytes || 100,
    uploadedBy: overrides.uploadedBy,
    scanStatus: overrides.scanStatus || "PendingScan",
    expiryDate: overrides.expiryDate || null,
    reviewStatus: overrides.reviewStatus || "Pending",
    versionNumber: overrides.versionNumber || 1,
    isCurrentVersion: overrides.isCurrentVersion ?? true,
    supersedesDocumentId: overrides.supersedesDocumentId || null,
    isDeleted: overrides.isDeleted ?? false,
    deletedAt: overrides.deletedAt || null,
    deletedBy: overrides.deletedBy || null
  });
  document.createdAt = new Date();
  document.updatedAt = new Date();
  state.documents.push(document);
  return document;
}

function createSubmissionRecord(overrides = {}) {
  const org = overrides.org || createOrg("Submission Org");
  const submission = new MonthlySubmission({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month || "2026-05",
    dueDate: new Date(),
    overallStatus: overrides.overallStatus || "Pending",
    items: overrides.items || [
      {
        itemKey: "EPF",
        itemLabel: "EPF",
        applicable: true,
        status: "Pending",
        reviewStatus: "Pending",
        naApprovalStatus: "Pending"
      }
    ],
    declaration: {
      status: "Pending",
      documentId: null,
      snapshot: null
    }
  });
  state.submissions.push(submission);
  return submission;
}

function createAccessToken(user) {
  return jwt.sign(
    {
      userId: user._id.toString(),
      orgId: user.orgId.toString(),
      role: user.role,
      vendorId: user.vendorId ? user.vendorId.toString() : null
    },
    privateKey,
    {
      algorithm: "RS256",
      expiresIn: "15m"
    }
  );
}

function authHeader(user) {
  return `Bearer ${createAccessToken(user)}`;
}

async function runTest(name, fn) {
  try {
    resetState();
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

async function uploadBaseDocument({ user, vendorId, fileName = "proof.pdf", buffer = pdfBuffer(), contentType = "application/pdf", fields = {} }) {
  return request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendorId.toString())
    .field("documentType", "ComplianceProof")
    .field("documentSubType", "EPF")
    .field("month", "2026-05")
    .attach("file", buffer, { filename: fileName, contentType })
    .field(fields);
}

async function testExpiringRouteNotTreatedAsId() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app).get("/api/v1/documents/expiring").set("Authorization", authHeader(user));
  assert.equal(response.status, 200);
}

async function testUploadRejectsUnsupportedMimeType() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const response = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", Buffer.from("hello"), { filename: "bad.txt", contentType: "text/plain" });

  assert.equal(response.status, 400);
}

async function testUploadRejectsMimeMagicMismatch() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const response = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", pngBuffer(), { filename: "bad.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 400);
}

async function testUploadRejectsEmptyFile() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const response = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", Buffer.alloc(0), { filename: "empty.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 400);
}

async function testUploadSanitizesUnsafeFileNames() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const response = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", pdfBuffer(), { filename: "../../evil.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.fileName.includes("/"), false);
  assert.equal(response.body.data.fileName.includes("\\"), false);
}

async function testUploadCreatesPendingScanDocument() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const response = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.scanStatus, "PendingScan");
}

async function testS3KeysNotExposed() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const response = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.s3Key, undefined);
  assert.equal(response.body.data.s3QuarantineKey, undefined);
}

async function testSignedUrlBlockedUnlessClean() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const response = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  const urlResponse = await request(app)
    .get(`/api/v1/documents/${response.body.data._id}/url`)
    .set("Authorization", authHeader(user));

  assert.equal(urlResponse.status, 403);
}

async function testGetDocumentByIdSanitizesStorageKeys() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const document = createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    uploadedBy: admin._id,
    scanStatus: "Clean",
    s3Key: "docs/internal",
    s3QuarantineKey: "quarantine/internal"
  });

  const response = await request(app)
    .get(`/api/v1/documents/${document._id.toString()}`)
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(response.body.data._id, document._id.toString());
  assert.equal(response.body.data.s3Key, undefined);
  assert.equal(response.body.data.s3QuarantineKey, undefined);
}

async function testSignedUrlWorksWhenClean() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const uploadResponse = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  const document = state.documents.find((entry) => entry._id.toString() === uploadResponse.body.data._id);
  await scanService.markDocumentScanStatus(document, "Clean");

  const urlResponse = await request(app)
    .get(`/api/v1/documents/${document._id.toString()}/url`)
    .set("Authorization", authHeader(user));

  assert.equal(urlResponse.status, 200);
  assert.ok(urlResponse.body.data.url.startsWith("mock://download/"));
}

async function testVendorContactCanAccessOwnVendorDocument() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const document = createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: vendorUser._id, scanStatus: "Clean", s3Key: "docs/key" });

  const response = await request(app)
    .get(`/api/v1/documents/${document._id.toString()}/url`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
}

async function testVendorContactGets404ForAnotherVendorDocument() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  const document = createDocumentRecord({ orgId: org._id, vendorId: otherVendor._id, uploadedBy: vendorUser._id, scanStatus: "Clean", s3Key: "docs/key" });

  const response = await request(app)
    .get(`/api/v1/documents/${document._id.toString()}/url`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 404);
}

async function testDocumentListOrgScoped() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const user = createUserRecord({ role: "admin", orgId: orgA._id });
  const vendorA = createVendorRecord({ orgId: orgA._id });
  const vendorB = createVendorRecord({ orgId: orgB._id });
  createDocumentRecord({ orgId: orgA._id, vendorId: vendorA._id, uploadedBy: user._id });
  createDocumentRecord({ orgId: orgB._id, vendorId: vendorB._id, uploadedBy: user._id });

  const response = await request(app).get("/api/v1/documents").set("Authorization", authHeader(user));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.pagination.total, 1);
}

async function testDocumentListReturnsPaginationMetadata() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id });

  const response = await request(app)
    .get("/api/v1/documents")
    .query({ page: 1, limit: 10 })
    .set("Authorization", authHeader(user));

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.pagination, {
    page: 1,
    limit: 10,
    total: 1,
    totalPages: 1,
    hasNextPage: false,
    hasPrevPage: false
  });
}

async function testDocumentPageLimitAppliedServerSide() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, fileName: "one.pdf" });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, fileName: "two.pdf" });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, fileName: "three.pdf" });

  const response = await request(app)
    .get("/api/v1/documents")
    .query({ page: 2, limit: 1 })
    .set("Authorization", authHeader(user));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.pagination.page, 2);
  assert.equal(response.body.pagination.limit, 1);
  assert.equal(response.body.pagination.total, 3);
  assert.equal(response.body.pagination.totalPages, 3);
  assert.equal(response.body.pagination.hasNextPage, true);
  assert.equal(response.body.pagination.hasPrevPage, true);
}

async function testDocumentFiltersStillWorkWithPagination() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, documentType: "Licence", documentSubType: "LabourLicence", reviewStatus: "Approved" });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, documentType: "Contract", documentSubType: "MSA", reviewStatus: "Pending" });

  const response = await request(app)
    .get("/api/v1/documents")
    .query({ documentType: "Licence", reviewStatus: "Approved", page: 1, limit: 10 })
    .set("Authorization", authHeader(user));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].documentType, "Licence");
  assert.equal(response.body.pagination.total, 1);
}

async function testQueryArraysRejected() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app)
    .get("/api/v1/documents")
    .query({ month: ["2026-05", "2026-06"] })
    .set("Authorization", authHeader(user));

  assert.equal(response.status, 400);
}

async function testDocumentUnknownQueryRejected() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app)
    .get("/api/v1/documents")
    .query({ unsupported: "true" })
    .set("Authorization", authHeader(user));

  assert.equal(response.status, 400);
}

async function testDocumentMaxLimitEnforced() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app)
    .get("/api/v1/documents")
    .query({ limit: 1000 })
    .set("Authorization", authHeader(user));

  assert.equal(response.status, 200);
  assert.equal(response.body.pagination.limit, 100);
}

async function testVendorContactOnlySeesOwnDocumentsInList() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  createDocumentRecord({ orgId: org._id, vendorId: ownVendor._id, uploadedBy: vendorUser._id });
  createDocumentRecord({ orgId: org._id, vendorId: otherVendor._id, uploadedBy: vendorUser._id });

  const response = await request(app).get("/api/v1/documents").set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorId, ownVendor._id.toString());
}

async function testSoftDeleteDoesNotHardDelete() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const document = createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: admin._id, scanStatus: "Clean", s3Key: "docs/key" });

  const response = await request(app)
    .delete(`/api/v1/documents/${document._id.toString()}`)
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(state.documents.length, 1);
  assert.equal(state.documents[0].isDeleted, true);
}

async function testDefaultListExcludesSoftDeleted() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, isDeleted: true });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, isDeleted: false });

  const response = await request(app).get("/api/v1/documents").set("Authorization", authHeader(user));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
}

async function testReuploadIncrementsVersionAndSupersedesPrevious() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });

  const first = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "ComplianceProof")
    .field("documentSubType", "EPF")
    .field("month", "2026-05")
    .attach("file", pdfBuffer(), { filename: "v1.pdf", contentType: "application/pdf" });

  const second = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(user))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "ComplianceProof")
    .field("documentSubType", "EPF")
    .field("month", "2026-05")
    .attach("file", pdfBuffer(), { filename: "v2.pdf", contentType: "application/pdf" });

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  const firstDoc = state.documents.find((entry) => entry._id.toString() === first.body.data._id);
  const secondDoc = state.documents.find((entry) => entry._id.toString() === second.body.data._id);
  assert.equal(firstDoc.isCurrentVersion, false);
  assert.equal(secondDoc.versionNumber, 2);
  assert.equal(secondDoc.supersedesDocumentId.toString(), firstDoc._id.toString());
}

async function testVersionsReturnsLineage() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const v1 = createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, documentSubType: "EPF", month: "2026-05", versionNumber: 1, isCurrentVersion: false });
  const v2 = createDocumentRecord({ orgId: org._id, vendorId: vendor._id, uploadedBy: user._id, documentSubType: "EPF", month: "2026-05", versionNumber: 2, supersedesDocumentId: v1._id });

  const response = await request(app)
    .get(`/api/v1/documents/${v2._id.toString()}/versions`)
    .set("Authorization", authHeader(user));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 2);
}

async function testSubmissionProofUploadLinksDocumentId() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/items/EPF/upload`)
    .set("Authorization", authHeader(vendorUser))
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 201);
  assert.ok(response.body.data.submission.items[0].documentId);
}

async function testSubmissionProofUploadSetsItemStatusSubmitted() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/items/EPF/upload`)
    .set("Authorization", authHeader(vendorUser))
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.submission.items[0].status, "Submitted");
}

async function testNonExistingItemKeyUploadFails() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/items/ESIC/upload`)
    .set("Authorization", authHeader(vendorUser))
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  assert.equal(response.status, 404);
}

async function testAuditLogsCreatedForDocumentActions() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });

  const upload = await request(app)
    .post("/api/v1/documents/upload")
    .set("Authorization", authHeader(admin))
    .field("vendorId", vendor._id.toString())
    .field("documentType", "Other")
    .field("documentSubType", "OTHER")
    .attach("file", pdfBuffer(), { filename: "proof.pdf", contentType: "application/pdf" });

  const document = state.documents.find((entry) => entry._id.toString() === upload.body.data._id);
  await scanService.markDocumentScanStatus(document, "Clean");

  await request(app)
    .get(`/api/v1/documents/${document._id.toString()}/url`)
    .set("Authorization", authHeader(admin));

  await request(app)
    .delete(`/api/v1/documents/${document._id.toString()}`)
    .set("Authorization", authHeader(admin));

  const actions = state.auditLogs.map((entry) => entry.action);
  assert.ok(actions.includes("DOCUMENT_UPLOADED"));
  assert.ok(actions.includes("DOCUMENT_VIEW_URL_GENERATED"));
  assert.ok(actions.includes("DOCUMENT_SOFT_DELETED"));
}

async function testNoWorkerRouteModelFileCreated() {
  const workerFilePath = path.join(process.cwd(), "server", "models", "Worker.js");
  assert.equal(fs.existsSync(workerFilePath), false);
  assert.equal(require("../models").Worker, undefined);
}

async function main() {
  installMocks();

  await runTest("/documents/expiring is not treated as :id", testExpiringRouteNotTreatedAsId);
  await runTest("upload rejects unsupported MIME type", testUploadRejectsUnsupportedMimeType);
  await runTest("upload rejects MIME/magic-byte mismatch", testUploadRejectsMimeMagicMismatch);
  await runTest("upload rejects empty file", testUploadRejectsEmptyFile);
  await runTest("upload sanitizes unsafe file names", testUploadSanitizesUnsafeFileNames);
  await runTest("upload creates document with scanStatus PendingScan", testUploadCreatesPendingScanDocument);
  await runTest("s3Key and s3QuarantineKey are not exposed", testS3KeysNotExposed);
  await runTest("signed URL is blocked unless scanStatus = Clean", testSignedUrlBlockedUnlessClean);
  await runTest("GET /documents/:id sanitizes storage keys", testGetDocumentByIdSanitizesStorageKeys);
  await runTest("signed URL works when scanStatus = Clean", testSignedUrlWorksWhenClean);
  await runTest("vendor_contact can access own vendor document", testVendorContactCanAccessOwnVendorDocument);
  await runTest("vendor_contact gets 404 for another vendor document", testVendorContactGets404ForAnotherVendorDocument);
  await runTest("document list returns pagination metadata", testDocumentListReturnsPaginationMetadata);
  await runTest("document page/limit are applied server-side", testDocumentPageLimitAppliedServerSide);
  await runTest("document filters still work with pagination", testDocumentFiltersStillWorkWithPagination);
  await runTest("document list is org-scoped", testDocumentListOrgScoped);
  await runTest("vendor_contact only sees own vendor documents", testVendorContactOnlySeesOwnDocumentsInList);
  await runTest("unknown query params are rejected", testDocumentUnknownQueryRejected);
  await runTest("query arrays/objects are rejected", testQueryArraysRejected);
  await runTest("max limit is enforced", testDocumentMaxLimitEnforced);
  await runTest("soft delete does not hard delete document", testSoftDeleteDoesNotHardDelete);
  await runTest("default list excludes soft-deleted documents", testDefaultListExcludesSoftDeleted);
  await runTest("re-upload increments versionNumber and supersedes previous document", testReuploadIncrementsVersionAndSupersedesPrevious);
  await runTest("/documents/:id/versions returns version lineage", testVersionsReturnsLineage);
  await runTest("submission item proof upload links documentId to items[]", testSubmissionProofUploadLinksDocumentId);
  await runTest("submission item proof upload sets item status Submitted", testSubmissionProofUploadSetsItemStatusSubmitted);
  await runTest("non-existing itemKey upload fails", testNonExistingItemKeyUploadFails);
  await runTest("audit logs are created for document actions", testAuditLogsCreatedForDocumentActions);
  await runTest("no Worker route/model/file is created", testNoWorkerRouteModelFileCreated);

  restoreMocks();

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

main().catch((error) => {
  restoreMocks();
  console.error(error);
  process.exit(1);
});
