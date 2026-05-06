const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const { privateKey } = require("./testEnv");
const app = require("../app");
const deficiencyService = require("../services/deficiencyService");
const riskEngine = require("../services/riskEngine");
const {
  User,
  Vendor,
  Deficiency,
  Document,
  MonthlySubmission,
  AuditLog,
  Organisation
} = require("../models");

const originalMethods = {
  userFindById: User.findById,
  userFindOne: User.findOne,
  vendorFindOne: Vendor.findOne,
  vendorSave: Vendor.prototype.save,
  deficiencyFind: Deficiency.find,
  deficiencyCountDocuments: Deficiency.countDocuments,
  deficiencyFindOne: Deficiency.findOne,
  deficiencyFindById: Deficiency.findById,
  deficiencySave: Deficiency.prototype.save,
  documentFind: Document.find,
  documentFindOne: Document.findOne,
  documentFindById: Document.findById,
  monthlyFind: MonthlySubmission.find,
  monthlyFindById: MonthlySubmission.findById,
  monthlySave: MonthlySubmission.prototype.save,
  auditCreate: AuditLog.create
};

const state = {
  users: [],
  vendors: [],
  deficiencies: [],
  documents: [],
  submissions: [],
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
  User.findOne = (filter) => createSingleQuery(state.users.find((entry) => matchesFilter(entry, filter)) || null);

  Vendor.findOne = (filter) => createSingleQuery(state.vendors.find((entry) => matchesFilter(entry, filter)) || null);
  Vendor.prototype.save = async function saveVendor() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();

    const index = state.vendors.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.vendors.push(this);
    } else {
      state.vendors[index] = this;
    }

    return this;
  };

  Deficiency.find = (filter) => createLeanQuery(state.deficiencies.filter((entry) => matchesFilter(entry, filter)));
  Deficiency.countDocuments = async (filter) => state.deficiencies.filter((entry) => matchesFilter(entry, filter)).length;
  Deficiency.findOne = (filter) => createSingleQuery(state.deficiencies.find((entry) => matchesFilter(entry, filter)) || null);
  Deficiency.findById = async (id) => state.deficiencies.find((entry) => entry._id.toString() === id.toString()) || null;
  Deficiency.prototype.save = async function saveDeficiency() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();

    const index = state.deficiencies.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.deficiencies.push(this);
    } else {
      state.deficiencies[index] = this;
    }

    return this;
  };

  Document.find = (filter) => createLeanQuery(state.documents.filter((entry) => matchesFilter(entry, filter)));
  Document.findOne = (filter) => createSingleQuery(state.documents.find((entry) => matchesFilter(entry, filter)) || null);
  Document.findById = async (id) => state.documents.find((entry) => entry._id.toString() === id.toString()) || null;

  MonthlySubmission.find = (filter) => createLeanQuery(state.submissions.filter((entry) => matchesFilter(entry, filter)));
  MonthlySubmission.findById = async (id) => state.submissions.find((entry) => entry._id.toString() === id.toString()) || null;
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
  User.findOne = originalMethods.userFindOne;
  Vendor.findOne = originalMethods.vendorFindOne;
  Vendor.prototype.save = originalMethods.vendorSave;
  Deficiency.find = originalMethods.deficiencyFind;
  Deficiency.countDocuments = originalMethods.deficiencyCountDocuments;
  Deficiency.findOne = originalMethods.deficiencyFindOne;
  Deficiency.findById = originalMethods.deficiencyFindById;
  Deficiency.prototype.save = originalMethods.deficiencySave;
  Document.find = originalMethods.documentFind;
  Document.findOne = originalMethods.documentFindOne;
  Document.findById = originalMethods.documentFindById;
  MonthlySubmission.find = originalMethods.monthlyFind;
  MonthlySubmission.findById = originalMethods.monthlyFindById;
  MonthlySubmission.prototype.save = originalMethods.monthlySave;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
  state.vendors.length = 0;
  state.deficiencies.length = 0;
  state.documents.length = 0;
  state.submissions.length = 0;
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
    siteIds: overrides.siteIds || [],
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

  vendor.createdAt = new Date();
  vendor.updatedAt = new Date();
  state.vendors.push(vendor);
  return vendor;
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
    dueDate: overrides.dueDate || new Date(),
    overallStatus: overrides.overallStatus || "Pending",
    items: overrides.items || [],
    declaration: overrides.declaration || {
      status: "Pending",
      documentId: null,
      snapshot: null
    }
  });

  submission.createdAt = new Date();
  submission.updatedAt = new Date();
  state.submissions.push(submission);
  return submission;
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
    resolvedAt: overrides.resolvedAt || null,
    autoCreated: overrides.autoCreated ?? false,
    timeline: overrides.timeline || []
  });

  deficiency.createdAt = new Date();
  deficiency.updatedAt = new Date();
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

async function testAdminAndComplianceCanCreateManualDeficiency() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "officer@example.com" });
  const vendor = createVendorRecord({ orgId: org._id });

  const adminResponse = await request(app)
    .post("/api/v1/deficiencies")
    .set("Authorization", authHeader(admin))
    .send({
      vendorId: vendor._id.toString(),
      deficiencyType: "Other",
      complianceItem: "EPF",
      description: "Manual issue noted for missing reconciliation proof",
      severity: "High"
    });

  const officerResponse = await request(app)
    .post("/api/v1/deficiencies")
    .set("Authorization", authHeader(officer))
    .send({
      vendorId: vendor._id.toString(),
      deficiencyType: "Other",
      complianceItem: "PT",
      description: "Compliance officer created another tracked issue",
      severity: "Medium"
    });

  assert.equal(adminResponse.status, 201);
  assert.equal(officerResponse.status, 201);
}

async function testViewerCannotCreateDeficiency() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });

  const response = await request(app)
    .post("/api/v1/deficiencies")
    .set("Authorization", authHeader(viewer))
    .send({
      vendorId: vendor._id.toString(),
      deficiencyType: "Other",
      complianceItem: "EPF",
      description: "Viewer should not create",
      severity: "Low"
    });

  assert.equal(response.status, 403);
}

async function testVendorContactCannotCreateDeficiency() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post("/api/v1/deficiencies")
    .set("Authorization", authHeader(vendorUser))
    .send({
      vendorId: vendor._id.toString(),
      deficiencyType: "Other",
      complianceItem: "EPF",
      description: "Vendor should not create",
      severity: "Low"
    });

  assert.equal(response.status, 403);
}

async function testVendorContactCanReadOwnDeficiency() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .get(`/api/v1/deficiencies/${deficiency._id.toString()}`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
}

async function testDeficiencyListReturnsPaginationMetadata() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .get("/api/v1/deficiencies")
    .query({ page: 1, limit: 10 })
    .set("Authorization", authHeader(admin));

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

async function testDeficiencyPageLimitAppliedServerSide() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, description: "one" });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, description: "two" });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, description: "three" });

  const response = await request(app)
    .get("/api/v1/deficiencies")
    .query({ page: 2, limit: 1 })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.pagination.page, 2);
  assert.equal(response.body.pagination.limit, 1);
  assert.equal(response.body.pagination.total, 3);
  assert.equal(response.body.pagination.totalPages, 3);
}

async function testDeficiencyFiltersStillWorkWithPagination() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "High", status: "Assigned" });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "Low", status: "Open" });

  const response = await request(app)
    .get("/api/v1/deficiencies")
    .query({ severity: "High", status: "Assigned", page: 1, limit: 10 })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].severity, "High");
  assert.equal(response.body.pagination.total, 1);
}

async function testVendorContactGets404ForAnotherVendorDeficiency() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: otherVendor._id });

  const response = await request(app)
    .get(`/api/v1/deficiencies/${deficiency._id.toString()}`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 404);
}

async function testVendorContactOnlySeesOwnDeficienciesInList() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  createDeficiencyRecord({ orgId: org._id, vendorId: ownVendor._id });
  createDeficiencyRecord({ orgId: org._id, vendorId: otherVendor._id });

  const response = await request(app)
    .get("/api/v1/deficiencies")
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorId, ownVendor._id.toString());
}

async function testDeficiencyListOrgScoped() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: orgA._id });
  const vendorA = createVendorRecord({ orgId: orgA._id });
  const vendorB = createVendorRecord({ orgId: orgB._id });
  createDeficiencyRecord({ orgId: orgA._id, vendorId: vendorA._id });
  createDeficiencyRecord({ orgId: orgB._id, vendorId: vendorB._id });

  const response = await request(app)
    .get("/api/v1/deficiencies")
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.pagination.total, 1);
}

async function testVendorContactCanSubmitResponseToOwnDeficiency() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, status: "Assigned" });

  const response = await request(app)
    .post(`/api/v1/deficiencies/${deficiency._id.toString()}/response`)
    .set("Authorization", authHeader(vendorUser))
    .send({ comment: "Uploading corrected proof shortly" });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.status, "Response Submitted");
}

async function testVendorContactCannotChangeStatusDirectly() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .patch(`/api/v1/deficiencies/${deficiency._id.toString()}/status`)
    .set("Authorization", authHeader(vendorUser))
    .send({ status: "Closed" });

  assert.equal(response.status, 403);
}

async function testStatusChangeAppendsTimelineEvent() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, status: "Open" });

  const response = await request(app)
    .patch(`/api/v1/deficiencies/${deficiency._id.toString()}/status`)
    .set("Authorization", authHeader(admin))
    .send({ status: "Assigned", comment: "Routing to compliance owner" });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.timeline.length, 1);
  assert.equal(response.body.data.timeline[0].action, "StatusChanged");
}

async function testResponseAppendsTimelineEvent() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, status: "Assigned" });

  const response = await request(app)
    .post(`/api/v1/deficiencies/${deficiency._id.toString()}/response`)
    .set("Authorization", authHeader(vendorUser))
    .send({ comment: "Attached response" });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.timeline.length, 1);
  assert.equal(response.body.data.timeline[0].action, "ResponseSubmitted");
}

async function testAssignAppendsTimelineEvent() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });
  const assignee = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "assignee@example.com" });
  const vendor = createVendorRecord({ orgId: org._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, status: "Open" });

  const response = await request(app)
    .patch(`/api/v1/deficiencies/${deficiency._id.toString()}/assign`)
    .set("Authorization", authHeader(admin))
    .send({ assignedTo: assignee._id.toString(), comment: "Please review" });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.timeline.length, 1);
  assert.equal(response.body.data.timeline[0].action, "Assigned");
}

async function testResponseFileMustBelongToSameOrgVendor() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const deficiency = createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, status: "Assigned" });
  const otherFile = createDocumentRecord({ orgId: org._id, vendorId: otherVendor._id });

  const response = await request(app)
    .post(`/api/v1/deficiencies/${deficiency._id.toString()}/response`)
    .set("Authorization", authHeader(vendorUser))
    .send({ comment: "Wrong file", fileId: otherFile._id.toString() });

  assert.equal(response.status, 400);
}

async function testDuplicateOpenAutoDeficiencyHelperIsIdempotent() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });

  const first = await deficiencyService.createMissingProofDeficiency(submission._id, "EPF");
  const second = await deficiencyService.createMissingProofDeficiency(submission._id, "EPF");

  assert.equal(first._id.toString(), second._id.toString());
  assert.equal(state.deficiencies.length, 1);
}

async function testClosedDeficiencyCanBeCreatedAgainByHelper() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });
  createDeficiencyRecord({
    orgId: org._id,
    vendorId: vendor._id,
    month: "2026-05",
    deficiencyType: "MissingProof",
    complianceItem: "EPF",
    status: "Closed",
    autoCreated: true
  });

  await deficiencyService.createMissingProofDeficiency(submission._id, "EPF");

  assert.equal(state.deficiencies.length, 2);
}

async function testRiskEngineUsesManualCriticalityAndVendorRiskRouteReturnsBreakdown() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id, manualCriticality: "High" });

  const breakdown = await riskEngine.getRiskBreakdown(vendor._id, org._id);
  const response = await request(app)
    .get(`/api/v1/vendors/${vendor._id.toString()}/risk`)
    .set("Authorization", authHeader(admin));

  assert.equal(breakdown.manualCriticality.points, 20);
  assert.equal(response.status, 200);
  assert.equal(response.body.data.breakdown.manualCriticality.points, 20);
}

async function testOverduePendingItemIncreasesRiskOnlyAfterDueDate() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    dueDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
    items: [{ itemKey: "EPF", itemLabel: "EPF", applicable: true, status: "Pending", reviewStatus: "Pending" }]
  });

  const overdueBreakdown = await riskEngine.getRiskBreakdown(vendor._id, org._id);

  resetState();
  const org2 = createOrg("Org B");
  const vendor2 = createVendorRecord({ orgId: org2._id });
  createSubmissionRecord({
    orgId: org2._id,
    vendorId: vendor2._id,
    dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
    items: [{ itemKey: "EPF", itemLabel: "EPF", applicable: true, status: "Pending", reviewStatus: "Pending" }]
  });

  const beforeDueBreakdown = await riskEngine.getRiskBreakdown(vendor2._id, org2._id);

  assert.equal(overdueBreakdown.overduePendingItems.length, 1);
  assert.equal(beforeDueBreakdown.overduePendingItems.length, 0);
}

async function testExpiredAndExpiringDocumentDoNotDoubleCount() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentType: "Licence",
    expiryDate: new Date(Date.now() - 24 * 60 * 60 * 1000)
  });

  const breakdown = await riskEngine.getRiskBreakdown(vendor._id, org._id);
  assert.equal(breakdown.documentExpiry.length, 1);
  assert.equal(breakdown.documentExpiry[0].points, 25);
}

async function testOpenHighCriticalDeficienciesIncreaseRisk() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "High", status: "Open" });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "Critical", status: "Escalated" });

  const breakdown = await riskEngine.getRiskBreakdown(vendor._id, org._id);
  assert.equal(breakdown.openDeficiencies.length, 2);
  assert.equal(breakdown.totals.rawScore, 55);
}

async function testApprovedClosedItemsDoNotIncreaseRisk() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    dueDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
    items: [{ itemKey: "EPF", itemLabel: "EPF", applicable: true, status: "Approved", reviewStatus: "Approved" }]
  });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "Critical", status: "Closed" });

  const breakdown = await riskEngine.getRiskBreakdown(vendor._id, org._id);
  assert.equal(breakdown.rejectedItems.length, 0);
  assert.equal(breakdown.openDeficiencies.length, 0);
  assert.equal(breakdown.totals.rawScore, 0);
}

async function testRecomputeStoresRiskScoreAndDerivedRiskLevel() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id, manualCriticality: "Critical" });
  createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    dueDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
    items: [
      { itemKey: "EPF", itemLabel: "EPF", applicable: true, status: "Pending", reviewStatus: "Pending" },
      { itemKey: "ESIC", itemLabel: "ESIC", applicable: true, status: "Rejected", reviewStatus: "Rejected" }
    ]
  });
  createDeficiencyRecord({ orgId: org._id, vendorId: vendor._id, severity: "Critical", status: "Open" });

  const { vendor: savedVendor, breakdown } = await riskEngine.recomputeAndStoreVendorRisk(vendor._id, org._id);
  assert.equal(savedVendor.riskScore, Math.min(breakdown.totals.rawScore, 100));
  assert.equal(savedVendor.riskLevel, "Critical");
}

async function testDeficiencyQueryArraysRejected() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/deficiencies")
    .query({ status: ["Open", "Closed"] })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 400);
}

async function testDeficiencyUnknownQueryRejected() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app)
    .get("/api/v1/deficiencies")
    .query({ unsupported: "true" })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 400);
}

async function testDeficiencyMaxLimitEnforced() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app)
    .get("/api/v1/deficiencies")
    .query({ limit: 500 })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(response.body.pagination.limit, 100);
}

async function testAuditLogsCreatedForDeficiencyAndRiskActions() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });
  const assignee = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "assignee@example.com" });
  const vendor = createVendorRecord({ orgId: org._id, manualCriticality: "High" });

  const createResponse = await request(app)
    .post("/api/v1/deficiencies")
    .set("Authorization", authHeader(admin))
    .send({
      vendorId: vendor._id.toString(),
      deficiencyType: "Other",
      complianceItem: "EPF",
      description: "Manual audit trail test issue",
      severity: "High"
    });

  const deficiencyId = createResponse.body.data._id;

  await request(app)
    .patch(`/api/v1/deficiencies/${deficiencyId}/assign`)
    .set("Authorization", authHeader(admin))
    .send({ assignedTo: assignee._id.toString(), comment: "Assigning" });

  await request(app)
    .patch(`/api/v1/deficiencies/${deficiencyId}/status`)
    .set("Authorization", authHeader(admin))
    .send({ status: "Escalated", comment: "Escalating" });

  assert.ok(state.auditLogs.some((entry) => entry.action === "DEFICIENCY_CREATED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "DEFICIENCY_ASSIGNED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "DEFICIENCY_STATUS_CHANGED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "VENDOR_RISK_RECOMPUTED"));
}

async function testNoWorkerFileCreated() {
  const workerModelPath = path.join(process.cwd(), "server", "models", "Worker.js");
  const workerRoutePath = path.join(process.cwd(), "server", "routes", "workerRoutes.js");
  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function main() {
  installMocks();

  await runTest("admin/compliance_officer can create manual deficiency", testAdminAndComplianceCanCreateManualDeficiency);
  await runTest("viewer cannot create deficiency", testViewerCannotCreateDeficiency);
  await runTest("vendor_contact cannot create deficiency", testVendorContactCannotCreateDeficiency);
  await runTest("vendor_contact can read own vendor deficiency", testVendorContactCanReadOwnDeficiency);
  await runTest("deficiency list returns pagination metadata", testDeficiencyListReturnsPaginationMetadata);
  await runTest("deficiency page/limit are applied server-side", testDeficiencyPageLimitAppliedServerSide);
  await runTest("deficiency filters still work with pagination", testDeficiencyFiltersStillWorkWithPagination);
  await runTest("vendor_contact gets 404 for another vendor deficiency", testVendorContactGets404ForAnotherVendorDeficiency);
  await runTest("vendor_contact only sees own vendor deficiencies", testVendorContactOnlySeesOwnDeficienciesInList);
  await runTest("deficiency list remains org-scoped", testDeficiencyListOrgScoped);
  await runTest("vendor_contact can submit response to own deficiency", testVendorContactCanSubmitResponseToOwnDeficiency);
  await runTest("vendor_contact cannot change status directly", testVendorContactCannotChangeStatusDirectly);
  await runTest("status change appends timeline event", testStatusChangeAppendsTimelineEvent);
  await runTest("response appends timeline event", testResponseAppendsTimelineEvent);
  await runTest("assign appends timeline event", testAssignAppendsTimelineEvent);
  await runTest("fileId in response must belong to same org/vendor", testResponseFileMustBelongToSameOrgVendor);
  await runTest("duplicate open auto-deficiency helper is idempotent", testDuplicateOpenAutoDeficiencyHelperIsIdempotent);
  await runTest("closed deficiency is not duplicated by helper unless necessary", testClosedDeficiencyCanBeCreatedAgainByHelper);
  await runTest("risk engine uses manualCriticality as input", testRiskEngineUsesManualCriticalityAndVendorRiskRouteReturnsBreakdown);
  await runTest("overdue pending item increases risk only after dueDate", testOverduePendingItemIncreasesRiskOnlyAfterDueDate);
  await runTest("expired and expiring document do not double-count", testExpiredAndExpiringDocumentDoNotDoubleCount);
  await runTest("open high/critical deficiencies increase risk", testOpenHighCriticalDeficienciesIncreaseRisk);
  await runTest("approved/closed items do not increase risk", testApprovedClosedItemsDoNotIncreaseRisk);
  await runTest("recompute stores riskScore and derived riskLevel on Vendor", testRecomputeStoresRiskScoreAndDerivedRiskLevel);
  await runTest("query arrays/objects are rejected", testDeficiencyQueryArraysRejected);
  await runTest("unknown query params are rejected", testDeficiencyUnknownQueryRejected);
  await runTest("max limit is enforced", testDeficiencyMaxLimitEnforced);
  await runTest("audit logs are created for deficiency/risk actions", testAuditLogsCreatedForDeficiencyAndRiskActions);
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
