const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const { privateKey } = require("./testEnv");
const app = require("../app");
const storageService = require("../services/storageService");
const {
  User,
  Vendor,
  MonthlySubmission,
  Document,
  Deficiency,
  AuditLog,
  Organisation
} = require("../models");

const originalMethods = {
  userFindById: User.findById,
  userFind: User.find,
  vendorFindOne: Vendor.findOne,
  submissionFindOne: MonthlySubmission.findOne,
  documentFind: Document.find,
  documentFindOne: Document.findOne,
  deficiencyFind: Deficiency.find,
  auditFind: AuditLog.find,
  auditCreate: AuditLog.create
};

const state = {
  users: [],
  vendors: [],
  submissions: [],
  documents: [],
  deficiencies: [],
  auditLogs: []
};

class TestStorageAdapter {
  constructor() {
    this.objects = new Map();
  }

  async uploadToQuarantine() {
    throw new Error("Not used in evidence pack tests");
  }

  async promoteFromQuarantine() {
    throw new Error("Not used in evidence pack tests");
  }

  async generateSignedUrl() {
    throw new Error("Not used in evidence pack tests");
  }

  async readObjectBuffer({ key }) {
    if (!this.objects.has(key)) {
      throw new Error("Stored object not found");
    }

    return this.objects.get(key);
  }

  setObject(key, buffer) {
    this.objects.set(key, buffer);
  }
}

function pdfBuffer(marker) {
  return Buffer.from(`%PDF-1.4\n${marker}\n%%EOF`, "utf8");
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

  return Object.entries(filter).every(([key, value]) => compareValues(doc[key], value));
}

function createLeanQuery(items) {
  const working = [...items];
  return {
    sort(sortDefinition) {
      const [[field, direction]] = Object.entries(sortDefinition);
      working.sort((left, right) => {
        const leftValue = left[field] instanceof Date ? left[field].getTime() : left[field];
        const rightValue = right[field] instanceof Date ? right[field].getTime() : right[field];
        if (leftValue === rightValue) {
          return 0;
        }

        return leftValue > rightValue ? direction : -direction;
      });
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
  User.find = (filter) => createLeanQuery(state.users.filter((entry) => matchesFilter(entry, filter)));
  Vendor.findOne = (filter) => createSingleQuery(state.vendors.find((entry) => matchesFilter(entry, filter)) || null);
  MonthlySubmission.findOne = (filter) =>
    createSingleQuery(state.submissions.find((entry) => matchesFilter(entry, filter)) || null);
  Document.find = (filter) => createLeanQuery(state.documents.filter((entry) => matchesFilter(entry, filter)));
  Document.findOne = (filter) => createSingleQuery(state.documents.find((entry) => matchesFilter(entry, filter)) || null);
  Deficiency.find = (filter) => createLeanQuery(state.deficiencies.filter((entry) => matchesFilter(entry, filter)));
  AuditLog.find = (filter) => createLeanQuery(state.auditLogs.filter((entry) => matchesFilter(entry, filter)));
  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };
}

function restoreMocks() {
  User.findById = originalMethods.userFindById;
  User.find = originalMethods.userFind;
  Vendor.findOne = originalMethods.vendorFindOne;
  MonthlySubmission.findOne = originalMethods.submissionFindOne;
  Document.find = originalMethods.documentFind;
  Document.findOne = originalMethods.documentFindOne;
  Deficiency.find = originalMethods.deficiencyFind;
  AuditLog.find = originalMethods.auditFind;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
  state.vendors.length = 0;
  state.submissions.length = 0;
  state.documents.length = 0;
  state.deficiencies.length = 0;
  state.auditLogs.length = 0;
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
    legalName: overrides.legalName || "Vendor A Pvt Ltd",
    vendorType: overrides.vendorType || "Security",
    siteIds: overrides.siteIds || [],
    departmentOwner: overrides.departmentOwner || null,
    complianceOwner: overrides.complianceOwner || null,
    status: overrides.status || "Active",
    riskScore: overrides.riskScore ?? 0,
    riskLevel: overrides.riskLevel || "Low",
    manualCriticality: overrides.manualCriticality || "None",
    applicableCompliances: overrides.applicableCompliances || {
      epf: true,
      esic: true,
      pt: false,
      lwf: false,
      clra: false,
      posh: false
    }
  });

  state.vendors.push(vendor);
  return vendor;
}

function createDocumentRecord(overrides = {}) {
  const org = overrides.org || createOrg("Document Org");
  const document = new Document({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    documentType: overrides.documentType || "ComplianceProof",
    documentSubType: overrides.documentSubType || "EPF",
    month: overrides.month ?? "2026-05",
    fileName: overrides.fileName || "proof.pdf",
    s3Key: overrides.s3Key ?? "docs/mock",
    s3QuarantineKey: overrides.s3QuarantineKey || null,
    mimeType: overrides.mimeType || "application/pdf",
    fileSizeBytes: overrides.fileSizeBytes || 100,
    uploadedBy: overrides.uploadedBy || new mongoose.Types.ObjectId(),
    scanStatus: overrides.scanStatus || "Clean",
    expiryDate: overrides.expiryDate || null,
    reviewStatus: overrides.reviewStatus || "Pending",
    versionNumber: overrides.versionNumber || 1,
    isCurrentVersion: overrides.isCurrentVersion ?? true,
    supersedesDocumentId: overrides.supersedesDocumentId || null,
    isDeleted: overrides.isDeleted ?? false
  });

  state.documents.push(document);
  return document;
}

function createSubmissionRecord(overrides = {}) {
  const org = overrides.org || createOrg("Submission Org");
  const submission = new MonthlySubmission({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month || "2026-05",
    dueDate: overrides.dueDate || new Date(),
    overallStatus: overrides.overallStatus || "Submitted",
    items: overrides.items || [],
    declaration: overrides.declaration || {
      status: "Submitted",
      documentId: null,
      snapshot: { acknowledgements: 1 }
    },
    reviewedAt: overrides.reviewedAt || new Date(),
    submittedAt: overrides.submittedAt || new Date()
  });

  state.submissions.push(submission);
  return submission;
}

function createDeficiencyRecord(overrides = {}) {
  const org = overrides.org || createOrg("Deficiency Org");
  const deficiency = new Deficiency({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month ?? "2026-05",
    deficiencyType: overrides.deficiencyType || "MissingProof",
    complianceItem: overrides.complianceItem || "EPF",
    description: overrides.description || "Deficiency description",
    severity: overrides.severity || "Medium",
    status: overrides.status || "Open",
    assignedTo: overrides.assignedTo || null,
    autoCreated: overrides.autoCreated ?? false,
    timeline: overrides.timeline || []
  });

  state.deficiencies.push(deficiency);
  return deficiency;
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

function zipParser(res, callback) {
  const chunks = [];
  res.on("data", (chunk) => chunks.push(chunk));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
}

async function requestEvidencePack(user, vendorId, month = "2026-05") {
  return request(app)
    .get(`/api/v1/vendors/${vendorId.toString()}/evidence-pack`)
    .query({ month })
    .buffer(true)
    .parse(zipParser)
    .set("Authorization", authHeader(user));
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

function zipText(buffer) {
  return buffer.toString("utf8");
}

function setupBasePackFixture() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com", name: "Admin User" });
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "officer@example.com", name: "Officer User" });
  const reviewer = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "reviewer@example.com", name: "Reviewer User" });
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "Evidence Vendor" });
  const declarationDoc = createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentType: "Declaration",
    documentSubType: "Declaration",
    month: "2026-05",
    s3Key: "docs/declaration-clean",
    fileName: "../../dangerous.pdf",
    scanStatus: "Clean"
  });
  const proofDoc = createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentType: "ComplianceProof",
    documentSubType: "EPF",
    month: "2026-05",
    s3Key: "docs/proof-clean",
    fileName: "../../evil-proof.pdf",
    scanStatus: "Clean"
  });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentType: "ComplianceProof",
    documentSubType: "ESIC",
    month: "2026-05",
    s3Key: "docs/proof-pending",
    fileName: "pending.pdf",
    scanStatus: "PendingScan"
  });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentType: "ComplianceProof",
    documentSubType: "PT",
    month: "2026-05",
    s3Key: "docs/proof-infected",
    fileName: "infected.pdf",
    scanStatus: "Infected"
  });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentType: "ComplianceProof",
    documentSubType: "LWF",
    month: "2026-05",
    s3Key: "docs/proof-deleted",
    fileName: "deleted.pdf",
    scanStatus: "Clean",
    isDeleted: true
  });

  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    month: "2026-05",
    items: [
      {
        itemKey: "EPF",
        itemLabel: "EPF Proof",
        status: "Approved",
        reviewStatus: "Approved",
        reviewedBy: reviewer._id,
        reviewedAt: new Date(),
        documentId: proofDoc._id
      },
      {
        itemKey: "ESIC",
        itemLabel: "ESIC Proof",
        status: "NA",
        reviewStatus: "Pending",
        naReason: "Not applicable for this month because no ESIC-covered worker was deployed.",
        naApprovalStatus: "Pending",
        naMarkedBy: officer._id,
        naMarkedAt: new Date()
      },
      {
        itemKey: "PT",
        itemLabel: "PT Proof",
        status: "Rejected",
        reviewStatus: "Rejected",
        rejectionReason: "Unreadable proof"
      }
    ],
    declaration: {
      status: "Submitted",
      documentId: declarationDoc._id,
      snapshot: { signatoryName: "Signer One" },
      version: "v1",
      submittedAt: new Date(),
      submittedBy: officer._id,
      authorisedSignatory: "Signer One",
      authorisedEmail: "signer@example.com"
    }
  });

  createDeficiencyRecord({
    orgId: org._id,
    vendorId: vendor._id,
    month: "2026-05",
    deficiencyType: "MissingProof",
    complianceItem: "PT",
    description: "PT proof was rejected and needs replacement",
    status: "Rejected",
    timeline: [
      {
        actorId: officer._id,
        actorRole: "compliance_officer",
        action: "StatusChanged",
        comment: "Rejected proof",
        newStatus: "Rejected",
        createdAt: new Date()
      }
    ]
  });

  state.auditLogs.push({
    orgId: org._id,
    actorId: officer._id,
    actorRole: officer.role,
    action: "SUBMISSION_REVIEWED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    after: { month: "2026-05", vendorId: vendor._id },
    timestamp: new Date()
  });

  const adapter = new TestStorageAdapter();
  adapter.setObject("docs/proof-clean", pdfBuffer("CLEAN-PROOF-DATA"));
  adapter.setObject("docs/declaration-clean", pdfBuffer("DECLARATION-PDF-DATA"));
  storageService.setStorageAdapter(adapter);

  return {
    org,
    admin,
    officer,
    reviewer,
    vendor,
    submission,
    adapter
  };
}

async function testComplianceOfficerCanGenerateEvidencePack() {
  const { officer, vendor } = setupBasePackFixture();
  const response = await requestEvidencePack(officer, vendor._id);
  assert.equal(response.status, 200);
}

async function testAdminCanGenerateEvidencePack() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await requestEvidencePack(admin, vendor._id);
  assert.equal(response.status, 200);
}

async function testViewerCannotGenerateEvidencePack() {
  const { vendor, org } = setupBasePackFixture();
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const response = await requestEvidencePack(viewer, vendor._id);
  assert.equal(response.status, 403);
}

async function testVendorContactCannotGenerateEvidencePack() {
  const { vendor, org } = setupBasePackFixture();
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const response = await requestEvidencePack(vendorUser, vendor._id);
  assert.equal(response.status, 403);
}

async function testOtherOrgVendorReturns404() {
  const { admin } = setupBasePackFixture();
  const otherOrg = createOrg("Other Org");
  const otherVendor = createVendorRecord({ orgId: otherOrg._id, vendorName: "Foreign Vendor" });
  const response = await requestEvidencePack(admin, otherVendor._id);
  assert.equal(response.status, 404);
}

async function testMonthValidationWorks() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await request(app)
    .get(`/api/v1/vendors/${vendor._id.toString()}/evidence-pack`)
    .query({ month: "2026-13" })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 400);
}

async function testQueryArraysRejected() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await request(app)
    .get(`/api/v1/vendors/${vendor._id.toString()}/evidence-pack?month=2026-05&month=2026-06`)
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 400);
}

async function testZipHeadersCorrect() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await requestEvidencePack(admin, vendor._id);
  assert.equal(response.headers["content-type"], "application/zip");
  assert.match(response.headers["content-disposition"], /evidence-pack-/);
  assert.equal(response.headers["x-content-type-options"], "nosniff");
}

async function testZipContainsSummaryAndRequiredSummaries() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await requestEvidencePack(admin, vendor._id);
  const text = zipText(response.body);
  assert.match(text, /summary\/cover\.txt/);
  assert.match(text, /summary\/item-status-summary\.json/);
  assert.match(text, /summary\/deficiencies\.json/);
  assert.match(text, /summary\/na-summary\.json/);
  assert.match(text, /summary\/audit-timeline\.json/);
  assert.match(text, /PT proof was rejected and needs replacement/);
  assert.match(text, /"itemKey": "ESIC"/);
  assert.match(text, /SUBMISSION_REVIEWED/);
}

async function testZipIncludesOnlyCleanDocumentsAndNotDeletedOrPending() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await requestEvidencePack(admin, vendor._id);
  const text = zipText(response.body);
  assert.match(text, /CLEAN-PROOF-DATA/);
  assert.match(text, /DECLARATION-PDF-DATA/);
  assert.doesNotMatch(text, /proof-pending/);
  assert.doesNotMatch(text, /proof-infected/);
  assert.doesNotMatch(text, /proof-deleted/);
}

async function testZipEntryNamesAreSystemGeneratedAndSanitized() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await requestEvidencePack(admin, vendor._id);
  const text = zipText(response.body);
  assert.match(text, /documents\/proof-001-EPF-2026-05\.pdf/);
  assert.doesNotMatch(text, /evil-proof\.pdf/);
  assert.doesNotMatch(text, /\.\.\//);
  assert.doesNotMatch(text, /\\\.\./);
}

async function testZipDoesNotExposeS3Keys() {
  const { admin, vendor } = setupBasePackFixture();
  const response = await requestEvidencePack(admin, vendor._id);
  const text = zipText(response.body);
  assert.doesNotMatch(text, /s3Key/);
  assert.doesNotMatch(text, /s3QuarantineKey/);
  assert.doesNotMatch(text, /docs\/proof-clean/);
}

async function testUnsupportedFilesSkipped() {
  const { admin, vendor, org, adapter } = setupBasePackFixture();
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentType: "ComplianceProof",
    documentSubType: "CUSTOM",
    month: "2026-05",
    s3Key: "docs/exe-clean",
    mimeType: "application/x-msdownload",
    scanStatus: "Clean"
  });
  adapter.setObject("docs/exe-clean", Buffer.from("MZ"));

  const response = await requestEvidencePack(admin, vendor._id);
  const text = zipText(response.body);
  assert.match(text, /MIME type is not allowed/);
  assert.doesNotMatch(text, /docs\/exe-clean/);
}

async function testMaxFileCountAndSizeNotes() {
  const { admin, vendor, org, adapter } = setupBasePackFixture();
  state.documents.length = 0;

  for (let index = 0; index < 51; index += 1) {
    createDocumentRecord({
      orgId: org._id,
      vendorId: vendor._id,
      documentType: "ComplianceProof",
      documentSubType: `EPF${index}`,
      month: "2026-05",
      s3Key: `docs/many-${index}`,
      fileSizeBytes: 1,
      scanStatus: "Clean"
    });
    adapter.setObject(`docs/many-${index}`, pdfBuffer(`COUNT-${index}`));
  }

  const responseCount = await requestEvidencePack(admin, vendor._id);
  const textCount = zipText(responseCount.body);
  assert.match(textCount, /Document count limit reached/);

  resetState();
  const fixture = setupBasePackFixture();
  state.documents.length = 0;
  createDocumentRecord({
    orgId: fixture.org._id,
    vendorId: fixture.vendor._id,
    documentType: "ComplianceProof",
    documentSubType: "HUGE",
    month: "2026-05",
    s3Key: "docs/huge",
    fileSizeBytes: 101 * 1024 * 1024,
    scanStatus: "Clean"
  });
  fixture.adapter.setObject("docs/huge", pdfBuffer("HUGE"));

  const responseSize = await requestEvidencePack(fixture.admin, fixture.vendor._id);
  const textSize = zipText(responseSize.body);
  assert.match(textSize, /Document total-size limit reached/);
}

async function testMissingDeclarationDoesNotFailAndAddsNote() {
  const { admin, vendor } = setupBasePackFixture();
  state.submissions[0].declaration.documentId = null;

  const response = await requestEvidencePack(admin, vendor._id);
  const text = zipText(response.body);
  assert.equal(response.status, 200);
  assert.match(text, /Declaration document was not available/);
}

async function testUnreadableCleanDocumentAddsNote() {
  const { admin, vendor } = setupBasePackFixture();
  state.documents[1].s3Key = "docs/missing-clean";

  const response = await requestEvidencePack(admin, vendor._id);
  const text = zipText(response.body);
  assert.equal(response.status, 200);
  assert.match(text, /Could not read clean document/);
}

async function testAuditLogCreatedAndNoWorkerFile() {
  const { admin, vendor } = setupBasePackFixture();
  await requestEvidencePack(admin, vendor._id);
  assert.ok(state.auditLogs.some((entry) => entry.action === "EVIDENCE_PACK_GENERATED"));

  const workerModelPath = path.join(process.cwd(), "server", "models", "Worker.js");
  const workerRoutePath = path.join(process.cwd(), "server", "routes", "workerRoutes.js");
  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function main() {
  installMocks();

  await runTest("compliance_officer can generate evidence pack", testComplianceOfficerCanGenerateEvidencePack);
  await runTest("admin can generate evidence pack", testAdminCanGenerateEvidencePack);
  await runTest("viewer cannot generate evidence pack", testViewerCannotGenerateEvidencePack);
  await runTest("vendor_contact cannot generate evidence pack", testVendorContactCannotGenerateEvidencePack);
  await runTest("vendor from another org returns 404", testOtherOrgVendorReturns404);
  await runTest("month format validation works", testMonthValidationWorks);
  await runTest("query arrays/objects are rejected", testQueryArraysRejected);
  await runTest("ZIP response has correct headers", testZipHeadersCorrect);
  await runTest("ZIP contains summary cover and required summaries", testZipContainsSummaryAndRequiredSummaries);
  await runTest("ZIP includes only scanStatus=Clean documents", testZipIncludesOnlyCleanDocumentsAndNotDeletedOrPending);
  await runTest("ZIP entry names do not use user-supplied filenames and strip traversal", testZipEntryNamesAreSystemGeneratedAndSanitized);
  await runTest("ZIP does not expose s3Key or s3QuarantineKey", testZipDoesNotExposeS3Keys);
  await runTest("ZIP skips executable/unsupported files", testUnsupportedFilesSkipped);
  await runTest("ZIP enforces max file count and max total size notes", testMaxFileCountAndSizeNotes);
  await runTest("missing declaration.documentId does not fail pack and adds summary note", testMissingDeclarationDoesNotFailAndAddsNote);
  await runTest("unreadable clean document does not fail pack and adds summary note", testUnreadableCleanDocumentAddsNote);
  await runTest("audit log is created for pack generation and no Worker file exists", testAuditLogCreatedAndNoWorkerFile);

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
