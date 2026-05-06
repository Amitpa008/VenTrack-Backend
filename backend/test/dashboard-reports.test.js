const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const { privateKey } = require("./testEnv");
const app = require("../app");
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
  vendorFind: Vendor.find,
  submissionFind: MonthlySubmission.find,
  documentFind: Document.find,
  deficiencyFind: Deficiency.find,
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

function installMocks() {
  User.findById = async (id) => state.users.find((entry) => entry._id.toString() === id.toString()) || null;
  User.find = (filter) => createLeanQuery(state.users.filter((entry) => matchesFilter(entry, filter)));
  Vendor.find = (filter) => createLeanQuery(state.vendors.filter((entry) => matchesFilter(entry, filter)));
  MonthlySubmission.find = (filter) => createLeanQuery(state.submissions.filter((entry) => matchesFilter(entry, filter)));
  Document.find = (filter) => createLeanQuery(state.documents.filter((entry) => matchesFilter(entry, filter)));
  Deficiency.find = (filter) => createLeanQuery(state.deficiencies.filter((entry) => matchesFilter(entry, filter)));
  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };
}

function restoreMocks() {
  User.findById = originalMethods.userFindById;
  User.find = originalMethods.userFind;
  Vendor.find = originalMethods.vendorFind;
  MonthlySubmission.find = originalMethods.submissionFind;
  Document.find = originalMethods.documentFind;
  Deficiency.find = originalMethods.deficiencyFind;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
  state.vendors.length = 0;
  state.submissions.length = 0;
  state.documents.length = 0;
  state.deficiencies.length = 0;
  state.auditLogs.length = 0;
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
    role: overrides.role || "viewer",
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

function createSubmissionRecord(overrides = {}) {
  const org = overrides.org || createOrg("Submission Org");
  const submission = new MonthlySubmission({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month || "2026-05",
    dueDate: overrides.dueDate || new Date(),
    overallStatus: overrides.overallStatus || "Pending",
    items: overrides.items || [],
    declaration: overrides.declaration || {
      status: "Pending",
      documentId: null,
      snapshot: null
    },
    submittedAt: overrides.submittedAt || null,
    reviewedAt: overrides.reviewedAt || null
  });

  state.submissions.push(submission);
  return submission;
}

function createDocumentRecord(overrides = {}) {
  const org = overrides.org || createOrg("Document Org");
  const document = new Document({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    documentType: overrides.documentType || "Licence",
    documentSubType: overrides.documentSubType || "LabourLicence",
    month: overrides.month ?? null,
    fileName: overrides.fileName || "doc.pdf",
    s3Key: overrides.s3Key || "docs/key",
    s3QuarantineKey: overrides.s3QuarantineKey || null,
    mimeType: "application/pdf",
    fileSizeBytes: 100,
    uploadedBy: overrides.uploadedBy || new mongoose.Types.ObjectId(),
    scanStatus: overrides.scanStatus || "Clean",
    expiryDate: overrides.expiryDate ?? null,
    reviewStatus: overrides.reviewStatus || "Pending",
    versionNumber: overrides.versionNumber || 1,
    isCurrentVersion: overrides.isCurrentVersion ?? true,
    supersedesDocumentId: overrides.supersedesDocumentId || null,
    isDeleted: overrides.isDeleted ?? false
  });

  state.documents.push(document);
  return document;
}

function createDeficiencyRecord(overrides = {}) {
  const org = overrides.org || createOrg("Deficiency Org");
  const deficiency = new Deficiency({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month ?? null,
    deficiencyType: overrides.deficiencyType || "Other",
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

function csvLines(text) {
  return text.trim().split(/\r?\n/);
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

async function testViewerCanAccessDashboardSummary() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  createVendorRecord({ orgId: org._id, status: "Active" });

  const response = await request(app).get("/api/v1/dashboard/summary").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.activeVendorsCount, 1);
}

async function testVendorContactCannotAccessDashboardSummary() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });

  const response = await request(app).get("/api/v1/dashboard/summary").set("Authorization", authHeader(vendorUser));
  assert.equal(response.status, 403);
}

async function testDashboardSummaryIsOrgScoped() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const viewer = createUserRecord({ role: "viewer", orgId: orgA._id });
  createVendorRecord({ orgId: orgA._id, status: "Active", riskLevel: "High" });
  createVendorRecord({ orgId: orgB._id, status: "Active", riskLevel: "Critical" });
  createSubmissionRecord({ orgId: orgA._id, vendorId: state.vendors[0]._id, overallStatus: "Pending" });
  createSubmissionRecord({ orgId: orgB._id, vendorId: state.vendors[1]._id, overallStatus: "Pending" });

  const response = await request(app).get("/api/v1/dashboard/summary").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.activeVendorsCount, 1);
  assert.equal(response.body.data.pendingSubmissionsCount, 1);
}

async function testDashboardRiskReturnsTop10HighRiskActiveVendors() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const owner = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "owner@example.com" });

  for (let index = 0; index < 12; index += 1) {
    createVendorRecord({
      orgId: org._id,
      vendorName: `Vendor ${index}`,
      riskScore: index + 1,
      riskLevel: index >= 8 ? "High" : "Low",
      complianceOwner: owner._id,
      departmentOwner: owner._id,
      status: "Active"
    });
  }

  createVendorRecord({
    orgId: org._id,
    vendorName: "Suspended Higher Risk",
    riskScore: 999,
    riskLevel: "Critical",
    status: "Suspended"
  });

  const response = await request(app).get("/api/v1/dashboard/risk").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 10);
  assert.equal(response.body.data[0].vendorName, "Vendor 11");
  assert.equal(response.body.data.some((row) => row.vendorName === "Suspended Higher Risk"), false);
}

async function testVendorComplianceReportValidatesMonthRange() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/reports/vendor-compliance")
    .query({ monthFrom: "2026-06", monthTo: "2026-05" })
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 400);
}

async function testVendorComplianceReportIsOrgScoped() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const viewer = createUserRecord({ role: "viewer", orgId: orgA._id });
  const vendorA = createVendorRecord({ orgId: orgA._id, vendorName: "Scoped A" });
  const vendorB = createVendorRecord({ orgId: orgB._id, vendorName: "Scoped B" });
  createSubmissionRecord({ orgId: orgA._id, vendorId: vendorA._id, month: "2026-05" });
  createSubmissionRecord({ orgId: orgB._id, vendorId: vendorB._id, month: "2026-05" });

  const response = await request(app).get("/api/v1/reports/vendor-compliance").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorName, "Scoped A");
}

async function testDeficiencySummaryGroupsBySeverityStatusType() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "High", status: "Open", deficiencyType: "MissingProof" });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "Critical", status: "Escalated", deficiencyType: "ExpiredLicence" });

  const response = await request(app).get("/api/v1/reports/deficiency-summary").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.grouped.bySeverity.High, 1);
  assert.equal(response.body.grouped.byStatus.Escalated, 1);
  assert.equal(response.body.grouped.byDeficiencyType.MissingProof, 1);
}

async function testExpiryCalendarDefaultsToNext90Days() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "Expiring Vendor" });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    expiryDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    isDeleted: false
  });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    expiryDate: new Date(Date.now() + 120 * 24 * 60 * 60 * 1000),
    isDeleted: false
  });

  const response = await request(app).get("/api/v1/reports/expiry-calendar").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorName, "Expiring Vendor");
}

async function testExpiryCalendarExcludesDeletedDocuments() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    expiryDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
    isDeleted: true
  });

  const response = await request(app).get("/api/v1/reports/expiry-calendar").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 0);
}

async function testNaApprovalsReportReturnsNaItemLevelRows() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const marker = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "marker@example.com" });
  const reviewer = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "reviewer@example.com" });
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "NA Vendor" });
  createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    month: "2026-05",
    items: [
      {
        itemKey: "EPF",
        itemLabel: "EPF Proof",
        applicable: true,
        status: "NA",
        naReason: "Not applicable for this vendor for the reported month.",
        naApprovalStatus: "Approved",
        naMarkedBy: marker._id,
        naMarkedAt: new Date(),
        naReviewedBy: reviewer._id,
        naReviewedAt: new Date()
      },
      {
        itemKey: "ESIC",
        itemLabel: "ESIC Proof",
        applicable: true,
        status: "Submitted",
        naApprovalStatus: "Pending"
      }
    ]
  });

  const response = await request(app).get("/api/v1/reports/na-approvals").set("Authorization", authHeader(viewer));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorName, "NA Vendor");
}

async function testReportQueryArraysRejected() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/reports/vendor-compliance")
    .query({ status: ["Pending", "Submitted"] })
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 400);
}

async function testUnknownReportQueryFieldsRejected() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/reports/expiry-calendar")
    .query({ unknownField: "x" })
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 400);
}

async function testCsvExportSanitizesFormulaInjection() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "=DangerVendor" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });

  const response = await request(app)
    .get("/api/v1/reports/vendor-compliance/export")
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 200);
  assert.match(response.text, /'=DangerVendor/);
}

async function testCsvExportUsesSameFiltersAsJsonReport() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendorA = createVendorRecord({ orgId: org._id, vendorName: "Vendor A" });
  const vendorB = createVendorRecord({ orgId: org._id, vendorName: "Vendor B" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendorA._id, month: "2026-05" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendorB._id, month: "2026-06" });

  const jsonResponse = await request(app)
    .get("/api/v1/reports/vendor-compliance")
    .query({ vendorId: vendorA._id.toString() })
    .set("Authorization", authHeader(viewer));

  const csvResponse = await request(app)
    .get("/api/v1/reports/vendor-compliance/export")
    .query({ vendorId: vendorA._id.toString() })
    .set("Authorization", authHeader(viewer));

  assert.equal(jsonResponse.status, 200);
  assert.equal(jsonResponse.body.data.length, 1);
  assert.equal(csvResponse.status, 200);
  assert.equal(csvLines(csvResponse.text).length, 2);
  assert.match(csvResponse.text, /Vendor A/);
  assert.doesNotMatch(csvResponse.text, /Vendor B/);
}

async function testCsvExportDoesNotExposeSensitiveFieldsOrS3Keys() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "Vendor A" });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    expiryDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
    s3Key: "secret/final",
    s3QuarantineKey: "secret/quarantine"
  });

  const response = await request(app)
    .get("/api/v1/reports/expiry-calendar/export")
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 200);
  assert.doesNotMatch(response.text, /s3Key/i);
  assert.doesNotMatch(response.text, /quarantine/i);
  assert.doesNotMatch(response.text, /passwordHash/i);
}

async function testAuditLogsCreatedForReportDashboardAccess() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "Vendor A" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });
  createDocumentRecord({ orgId: org._id, vendorId: vendor._id, expiryDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) });

  await request(app).get("/api/v1/dashboard/summary").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/dashboard/risk").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/vendor-compliance").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/vendor-compliance/export").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/deficiency-summary").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/deficiency-summary/export").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/expiry-calendar").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/expiry-calendar/export").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/na-approvals").set("Authorization", authHeader(viewer));
  await request(app).get("/api/v1/reports/na-approvals/export").set("Authorization", authHeader(viewer));

  const actions = state.auditLogs.map((entry) => entry.action);
  assert.ok(actions.includes("DASHBOARD_SUMMARY_VIEWED"));
  assert.ok(actions.includes("DASHBOARD_RISK_VIEWED"));
  assert.ok(actions.includes("REPORT_VENDOR_COMPLIANCE_VIEWED"));
  assert.ok(actions.includes("REPORT_VENDOR_COMPLIANCE_EXPORTED"));
  assert.ok(actions.includes("REPORT_DEFICIENCY_SUMMARY_VIEWED"));
  assert.ok(actions.includes("REPORT_DEFICIENCY_SUMMARY_EXPORTED"));
  assert.ok(actions.includes("REPORT_EXPIRY_CALENDAR_VIEWED"));
  assert.ok(actions.includes("REPORT_EXPIRY_CALENDAR_EXPORTED"));
  assert.ok(actions.includes("REPORT_NA_APPROVALS_VIEWED"));
  assert.ok(actions.includes("REPORT_NA_APPROVALS_EXPORTED"));
}

async function testVendorContactCannotAccessAnyReportEndpoint() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });

  const reportResponse = await request(app)
    .get("/api/v1/reports/vendor-compliance")
    .set("Authorization", authHeader(vendorUser));
  const dashboardResponse = await request(app)
    .get("/api/v1/dashboard/risk")
    .set("Authorization", authHeader(vendorUser));

  assert.equal(reportResponse.status, 403);
  assert.equal(dashboardResponse.status, 403);
}

async function testNoWorkerFileCreated() {
  const workerModelPath = path.join(process.cwd(), "server", "models", "Worker.js");
  const workerRoutePath = path.join(process.cwd(), "server", "routes", "workerRoutes.js");
  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function main() {
  installMocks();

  await runTest("viewer can access dashboard summary", testViewerCanAccessDashboardSummary);
  await runTest("vendor_contact cannot access dashboard summary", testVendorContactCannotAccessDashboardSummary);
  await runTest("dashboard summary is org-scoped", testDashboardSummaryIsOrgScoped);
  await runTest("dashboard risk returns top 10 high-risk active vendors", testDashboardRiskReturnsTop10HighRiskActiveVendors);
  await runTest("vendor compliance report validates month range", testVendorComplianceReportValidatesMonthRange);
  await runTest("vendor compliance report is org-scoped", testVendorComplianceReportIsOrgScoped);
  await runTest("deficiency summary groups by severity/status/type", testDeficiencySummaryGroupsBySeverityStatusType);
  await runTest("expiry calendar defaults to next 90 days", testExpiryCalendarDefaultsToNext90Days);
  await runTest("expiry calendar excludes deleted documents", testExpiryCalendarExcludesDeletedDocuments);
  await runTest("NA approvals report returns NA item-level rows", testNaApprovalsReportReturnsNaItemLevelRows);
  await runTest("report query arrays/objects are rejected", testReportQueryArraysRejected);
  await runTest("unknown report query fields are rejected", testUnknownReportQueryFieldsRejected);
  await runTest("CSV export sanitizes formula injection", testCsvExportSanitizesFormulaInjection);
  await runTest("CSV export uses same filters as JSON report", testCsvExportUsesSameFiltersAsJsonReport);
  await runTest("CSV export does not expose sensitive fields or s3 keys", testCsvExportDoesNotExposeSensitiveFieldsOrS3Keys);
  await runTest("audit logs are created for report/dashboard access", testAuditLogsCreatedForReportDashboardAccess);
  await runTest("vendor_contact cannot access any report endpoint", testVendorContactCannotAccessAnyReportEndpoint);
  await runTest("no Worker route/model/file is created", testNoWorkerFileCreated);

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
