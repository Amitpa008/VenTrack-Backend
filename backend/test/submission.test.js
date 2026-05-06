const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const { privateKey } = require("./testEnv");

const app = require("../app");
const { User, Vendor, MonthlySubmission, OrgSettings, AuditLog, Organisation, Site, Document, Deficiency } = require("../models");

const originalMethods = {
  userFindById: User.findById,
  vendorFind: Vendor.find,
  vendorFindOne: Vendor.findOne,
  siteFind: Site.find,
  monthlyFind: MonthlySubmission.find,
  monthlyFindOne: MonthlySubmission.findOne,
  monthlyCountDocuments: MonthlySubmission.countDocuments,
  monthlySave: MonthlySubmission.prototype.save,
  orgSettingsFindOne: OrgSettings.findOne,
  documentFind: Document.find,
  documentFindOne: Document.findOne,
  deficiencyFind: Deficiency.find,
  auditCreate: AuditLog.create
};

const state = {
  users: [],
  vendors: [],
  sites: [],
  submissions: [],
  settings: [],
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
      return expected.$in.includes(actual);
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
    skip(value) {
      working = working.slice(value);
      return this;
    },
    limit(value) {
      working = working.slice(0, value);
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
  Vendor.find = (filter) => createLeanQuery(state.vendors.filter((entry) => matchesFilter(entry, filter)));
  Vendor.findOne = (filter) => createSingleQuery(state.vendors.find((entry) => matchesFilter(entry, filter)) || null);
  Site.find = (filter) => createLeanQuery(state.sites.filter((entry) => matchesFilter(entry, filter)));
  MonthlySubmission.find = (filter) => createLeanQuery(state.submissions.filter((entry) => matchesFilter(entry, filter)));
  MonthlySubmission.findOne = (filter) => createSingleQuery(state.submissions.find((entry) => matchesFilter(entry, filter)) || null);
  MonthlySubmission.countDocuments = async (filter) => state.submissions.filter((entry) => matchesFilter(entry, filter)).length;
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
  OrgSettings.findOne = (filter) => createSingleQuery(state.settings.find((entry) => matchesFilter(entry, filter)) || null);
  Document.find = (filter) => createLeanQuery(state.documents.filter((entry) => matchesFilter(entry, filter)));
  Document.findOne = (filter) => createSingleQuery(state.documents.find((entry) => matchesFilter(entry, filter)) || null);
  Deficiency.find = (filter) => createLeanQuery(state.deficiencies.filter((entry) => matchesFilter(entry, filter)));
  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };
}

function restoreMocks() {
  User.findById = originalMethods.userFindById;
  Vendor.find = originalMethods.vendorFind;
  Vendor.findOne = originalMethods.vendorFindOne;
  Site.find = originalMethods.siteFind;
  MonthlySubmission.find = originalMethods.monthlyFind;
  MonthlySubmission.findOne = originalMethods.monthlyFindOne;
  MonthlySubmission.countDocuments = originalMethods.monthlyCountDocuments;
  MonthlySubmission.prototype.save = originalMethods.monthlySave;
  OrgSettings.findOne = originalMethods.orgSettingsFindOne;
  Document.find = originalMethods.documentFind;
  Document.findOne = originalMethods.documentFindOne;
  Deficiency.find = originalMethods.deficiencyFind;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
  state.vendors.length = 0;
  state.sites.length = 0;
  state.submissions.length = 0;
  state.settings.length = 0;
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

function createSettingsRecord(overrides = {}) {
  const org = overrides.org || createOrg("Settings Org");
  const settings = new OrgSettings({
    orgId: overrides.orgId || org._id,
    monthlyComplianceDueDay: overrides.monthlyComplianceDueDay || 15,
    defaultComplianceItems: overrides.defaultComplianceItems || ["EPF", "ESIC", "PT"],
    timezone: overrides.timezone || "Asia/Kolkata",
    declarationRequired: true
  });
  state.settings.push(settings);
  return settings;
}

function createSiteRecord(overrides = {}) {
  const org = overrides.org || createOrg("Site Org");
  const site = new Site({
    orgId: overrides.orgId || org._id,
    name: overrides.name || "Mumbai HQ",
    state: overrides.state || "Maharashtra",
    city: overrides.city || "Mumbai",
    isActive: overrides.isActive ?? true
  });
  state.sites.push(site);
  return site;
}

function createSubmissionRecord(overrides = {}) {
  const org = overrides.org || createOrg("Submission Org");
  const submission = new MonthlySubmission({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month || "2026-05",
    dueDate: overrides.dueDate || new Date(),
    overallStatus: overrides.overallStatus || "Pending",
    items: overrides.items || [
      {
        itemKey: "EPF",
        itemLabel: "EPF",
        applicable: true,
        status: "Submitted",
        reviewStatus: "Pending",
        naApprovalStatus: "Pending"
      }
    ],
    declaration: overrides.declaration || {
      status: "Pending",
      documentId: null,
      snapshot: null
    }
  });
  state.submissions.push(submission);
  return submission;
}

function createDocumentRecord(overrides = {}) {
  const org = overrides.org || createOrg("Document Org");
  const document = new Document({
    _id: overrides._id || new mongoose.Types.ObjectId(),
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    documentType: overrides.documentType || "ComplianceProof",
    documentSubType: overrides.documentSubType || "EPF",
    month: overrides.month || "2026-05",
    fileName: overrides.fileName || "proof.pdf",
    s3Key: overrides.s3Key || "secure/key",
    s3QuarantineKey: overrides.s3QuarantineKey || "quarantine/key",
    mimeType: overrides.mimeType || "application/pdf",
    fileSizeBytes: overrides.fileSizeBytes || 1024,
    uploadedBy: overrides.uploadedBy || new mongoose.Types.ObjectId(),
    scanStatus: overrides.scanStatus || "Clean",
    reviewStatus: overrides.reviewStatus || "Pending",
    versionNumber: overrides.versionNumber || 1,
    isCurrentVersion: overrides.isCurrentVersion ?? true,
    supersedesDocumentId: overrides.supersedesDocumentId || null,
    isDeleted: overrides.isDeleted ?? false,
    createdAt: overrides.createdAt || new Date(),
    updatedAt: overrides.updatedAt || new Date()
  });
  state.documents.push(document);
  return document;
}

function createDeficiencyRecord(overrides = {}) {
  const org = overrides.org || createOrg("Deficiency Org");
  const deficiency = new Deficiency({
    _id: overrides._id || new mongoose.Types.ObjectId(),
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month || "2026-05",
    deficiencyType: overrides.deficiencyType || "MissingProof",
    complianceItem: overrides.complianceItem || "EPF",
    description: overrides.description || "Missing proof",
    severity: overrides.severity || "High",
    status: overrides.status || "Open",
    assignedTo: overrides.assignedTo || null,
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

async function testPendingRouteNotTreatedAsId() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app).get("/api/v1/submissions/pending").set("Authorization", authHeader(user));
  assert.equal(response.status, 200);
}

async function testGenerateRouteNotTreatedAsId() {
  const org = createOrg("Org A");
  const user = createUserRecord({ role: "admin", orgId: org._id });
  createSettingsRecord({ orgId: org._id });
  const response = await request(app).post("/api/v1/submissions/generate").set("Authorization", authHeader(user)).send({});
  assert.equal(response.status, 200);
}

async function testAdminCanGenerateSubmissionsForActiveVendors() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC", "PT"] });
  createVendorRecord({ orgId: org._id, vendorName: "Active Vendor", status: "Active", applicableCompliances: { epf: true, esic: false, pt: true, lwf: false, clra: false, posh: false } });
  createVendorRecord({ orgId: org._id, vendorName: "Suspended Vendor", status: "Suspended" });

  const response = await request(app)
    .post("/api/v1/submissions/generate")
    .set("Authorization", authHeader(admin))
    .send({});

  assert.equal(response.status, 200);
  assert.equal(response.body.data.createdCount, 1);
}

async function testDuplicateVendorMonthSubmissionNotCreated() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id, status: "Active" });
  createSettingsRecord({ orgId: org._id });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });

  const response = await request(app)
    .post("/api/v1/submissions/generate")
    .set("Authorization", authHeader(admin))
    .send({});

  assert.equal(response.status, 200);
  assert.equal(response.body.data.createdCount, 0);
}

async function testGeneratedItemsExcludeNonApplicableCompliances() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC", "PT"] });
  createVendorRecord({ orgId: org._id, status: "Active", applicableCompliances: { epf: true, esic: false, pt: true, lwf: false, clra: false, posh: false } });

  const response = await request(app)
    .post("/api/v1/submissions/generate")
    .set("Authorization", authHeader(admin))
    .send({});

  assert.equal(response.status, 200);
  const itemKeys = response.body.data.submissions[0].items.map((item) => item.itemKey);
  assert.deepEqual(itemKeys, ["EPF", "PT"]);
}

async function testDeclarationSeparateFromItems() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createSettingsRecord({ orgId: org._id });

  const response = await request(app)
    .post("/api/v1/submissions")
    .set("Authorization", authHeader(admin))
    .send({
      vendorId: vendor._id.toString(),
      month: "2026-05"
    });

  assert.equal(response.status, 201);
  assert.ok(Array.isArray(response.body.data.items));
  assert.ok(response.body.data.declaration);
  assert.equal(response.body.data.items.some((item) => item.itemKey === "Declaration"), false);
}

async function testViewerCanListReadSubmissions() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const listResponse = await request(app).get("/api/v1/submissions").set("Authorization", authHeader(viewer));
  const detailResponse = await request(app).get(`/api/v1/submissions/${submission._id.toString()}`).set("Authorization", authHeader(viewer));

  assert.equal(listResponse.status, 200);
  assert.equal(detailResponse.status, 200);
}

async function testSubmissionsListReturnsPaginationMetadata() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-06" });

  const response = await request(app)
    .get("/api/v1/submissions?page=1&limit=1")
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.deepEqual(response.body.pagination, {
    page: 1,
    limit: 1,
    total: 2,
    totalPages: 2,
    hasNextPage: true,
    hasPrevPage: false
  });
}

async function testPageLimitAppliedServerSide() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05", dueDate: new Date("2026-05-01") });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-06", dueDate: new Date("2026-06-01") });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-07", dueDate: new Date("2026-07-01") });

  const response = await request(app)
    .get("/api/v1/submissions?page=2&limit=1")
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.pagination.page, 2);
  assert.equal(response.body.pagination.hasPrevPage, true);
}

async function testFiltersWorkWithPagination() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const vendorA = createVendorRecord({ orgId: org._id, vendorName: "Vendor A" });
  const vendorB = createVendorRecord({ orgId: org._id, vendorName: "Vendor B" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendorA._id, month: "2026-05", overallStatus: "Pending" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendorA._id, month: "2026-06", overallStatus: "Approved" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendorB._id, month: "2026-05", overallStatus: "Pending" });

  const response = await request(app)
    .get(`/api/v1/submissions?vendorId=${vendorA._id.toString()}&month=2026-05&status=Pending&page=1&limit=10`)
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorId.toString(), vendorA._id.toString());
  assert.equal(response.body.data[0].month, "2026-05");
  assert.equal(response.body.data[0].overallStatus, "Pending");
}

async function testVendorContactOnlySeesOwnSubmissionsList() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  createSubmissionRecord({ orgId: org._id, vendorId: ownVendor._id, month: "2026-05" });
  createSubmissionRecord({ orgId: org._id, vendorId: otherVendor._id, month: "2026-06" });

  const response = await request(app)
    .get("/api/v1/submissions?page=1&limit=10")
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorId.toString(), ownVendor._id.toString());
}

async function testUnknownQueryParamsRejected() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/submissions?unexpected=true")
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 400);
}

async function testArrayPageQueryRejected() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/submissions?page[]=1")
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 400);
}

async function testMaxLimitEnforced() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/submissions?limit=101")
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 400);
}

async function testVendorContactCanReadOwnSubmission() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
}

async function testVendorContactGets404ForAnotherSubmission() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: otherVendor._id });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 404);
}

async function testVendorContactCannotReviewItems() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .patch(`/api/v1/submissions/${submission._id.toString()}/items/EPF`)
    .set("Authorization", authHeader(vendorUser))
    .send({ reviewStatus: "Approved" });

  assert.equal(response.status, 403);
}

async function testComplianceOfficerCanReviewItem() {
  const org = createOrg("Org A");
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .patch(`/api/v1/submissions/${submission._id.toString()}/items/EPF`)
    .set("Authorization", authHeader(officer))
    .send({ reviewStatus: "Approved", reviewNotes: "Looks good" });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.items[0].status, "Approved");
}

async function testRejectionRequiresRejectionReason() {
  const org = createOrg("Org A");
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .patch(`/api/v1/submissions/${submission._id.toString()}/items/EPF`)
    .set("Authorization", authHeader(officer))
    .send({ reviewStatus: "Rejected" });

  assert.equal(response.status, 400);
}

async function testNaReasonLessThan20Fails() {
  const org = createOrg("Org A");
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/items/EPF/na`)
    .set("Authorization", authHeader(officer))
    .send({ naReason: "Too short" });

  assert.equal(response.status, 400);
}

async function testSameUserCannotApproveOwnNa() {
  const org = createOrg("Org A");
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    items: [
      {
        itemKey: "EPF",
        itemLabel: "EPF",
        applicable: true,
        status: "NA",
        reviewStatus: "Pending",
        naReason: "This is a sufficiently detailed NA reason.",
        naMarkedBy: officer._id,
        naMarkedAt: new Date(),
        naApprovalStatus: "Pending"
      }
    ]
  });

  const response = await request(app)
    .patch(`/api/v1/submissions/${submission._id.toString()}/items/EPF/na-review`)
    .set("Authorization", authHeader(officer))
    .send({ approvalStatus: "Approved" });

  assert.equal(response.status, 403);
}

async function testDifferentComplianceUserCanApproveNa() {
  const org = createOrg("Org A");
  const marker = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "marker@example.com" });
  const approver = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "approver@example.com" });
  const vendor = createVendorRecord({ orgId: org._id });
  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    items: [
      {
        itemKey: "EPF",
        itemLabel: "EPF",
        applicable: true,
        status: "NA",
        reviewStatus: "Pending",
        naReason: "This is a sufficiently detailed NA reason.",
        naMarkedBy: marker._id,
        naMarkedAt: new Date(),
        naApprovalStatus: "Pending"
      }
    ]
  });

  const response = await request(app)
    .patch(`/api/v1/submissions/${submission._id.toString()}/items/EPF/na-review`)
    .set("Authorization", authHeader(approver))
    .send({ approvalStatus: "Approved" });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.items[0].naApprovalStatus, "Approved");
}

async function testDeclarationSnapshotCannotBeOverwritten() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    declaration: {
      status: "Submitted",
      documentId: null,
      snapshot: { existing: true },
      version: "v1.0",
      submittedAt: new Date(),
      submittedBy: vendorUser._id
    }
  });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/declaration`)
    .set("Authorization", authHeader(vendorUser))
    .send({
      snapshot: { updated: true },
      authorisedSignatory: "Vendor Signatory",
      authorisedEmail: "vendor@example.com",
      version: "v1.1"
    });

  assert.equal(response.status, 409);
}

async function testOrgIdFromBodyQueryIgnored() {
  const org = createOrg("Org A");
  const otherOrg = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  createSettingsRecord({ orgId: org._id });

  const createResponse = await request(app)
    .post("/api/v1/submissions")
    .set("Authorization", authHeader(admin))
    .send({
      orgId: otherOrg._id.toString(),
      vendorId: vendor._id.toString(),
      month: "2026-05"
    });

  const listResponse = await request(app)
    .get("/api/v1/submissions")
    .query({ orgId: otherOrg._id.toString() })
    .set("Authorization", authHeader(admin));

  assert.equal(createResponse.status, 201);
  assert.equal(createResponse.body.data.orgId, org._id.toString());
  assert.equal(listResponse.status, 200);
}

async function testArrayObjectQueryParamsRejected() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const response = await request(app)
    .get("/api/v1/submissions")
    .query({ month: ["2026-05", "2026-06"] })
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 400);
}

async function testAuditLogsCreatedForSubmissionActions() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "officer@example.com" });
  const vendor = createVendorRecord({ orgId: org._id });
  createSettingsRecord({ orgId: org._id });

  const createResponse = await request(app)
    .post("/api/v1/submissions")
    .set("Authorization", authHeader(admin))
    .send({
      vendorId: vendor._id.toString(),
      month: "2026-05"
    });

  assert.equal(createResponse.status, 201);
  const submissionId = createResponse.body.data._id;

  const reviewResponse = await request(app)
    .patch(`/api/v1/submissions/${submissionId}/items/EPF`)
    .set("Authorization", authHeader(officer))
    .send({ reviewStatus: "Approved", reviewNotes: "Reviewed" });

  assert.equal(reviewResponse.status, 200);
  const actions = state.auditLogs.map((entry) => entry.action);
  assert.ok(actions.includes("SUBMISSION_CREATED"));
  assert.ok(actions.includes("SUBMISSION_ITEM_UPDATED"));
}

async function testItemDetailReturnsEnrichedDetail() {
  const org = createOrg("Org A");
  const site = createSiteRecord({ orgId: org._id, name: "Mumbai HQ" });
  const reviewer = createUserRecord({ role: "compliance_officer", orgId: org._id, name: "Compliance Reviewer", email: "reviewer@example.com" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, name: "Vendor Contact", email: "vendor@example.com" });
  const vendor = createVendorRecord({ orgId: org._id, siteIds: [site._id] });
  vendorUser.vendorId = vendor._id;
  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    month: "2026-05",
    items: [
      {
        itemKey: "EPF",
        itemLabel: "EPF Proof",
        applicable: true,
        status: "Rejected",
        reviewStatus: "Rejected",
        reviewNotes: "Please attach the updated challan.",
        rejectionReason: "Wrong month proof attached.",
        reviewedBy: reviewer._id,
        reviewedAt: new Date("2026-05-12T09:00:00.000Z"),
        documentId: new mongoose.Types.ObjectId(),
        completionDate: new Date("2026-05-10T00:00:00.000Z"),
        comments: [
          {
            actorId: reviewer._id,
            actorRole: reviewer.role,
            comment: "Please re-upload with the correct month.",
            createdAt: new Date("2026-05-12T10:00:00.000Z")
          }
        ]
      }
    ]
  });
  const currentDocument = createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    _id: submission.items[0].documentId,
    documentSubType: "EPF",
    month: "2026-05",
    versionNumber: 2,
    reviewStatus: "Rejected",
    isCurrentVersion: true,
    createdAt: new Date("2026-05-11T10:00:00.000Z")
  });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    documentSubType: "EPF",
    month: "2026-05",
    versionNumber: 1,
    reviewStatus: "Approved",
    isCurrentVersion: false,
    createdAt: new Date("2026-05-09T10:00:00.000Z")
  });
  createDeficiencyRecord({
    orgId: org._id,
    vendorId: vendor._id,
    month: "2026-05",
    complianceItem: "EPF",
    description: "EPF proof requires correction."
  });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}/items/EPF/detail`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.vendorName, vendor.vendorName);
  assert.equal(response.body.data.month, "2026-05");
  assert.equal(response.body.data.monthLabel, "May 2026");
  assert.equal(response.body.data.location, "Mumbai HQ");
  assert.equal(response.body.data.activityName, "EPF Proof");
  assert.match(response.body.data.activityDescription, /monthly epf challan/i);
  assert.equal(response.body.data.currentDocument._id, currentDocument._id.toString());
  assert.equal(response.body.data.documentVersions.length, 2);
  assert.equal(response.body.data.relatedDeficiencies.length, 1);
  assert.equal(response.body.data.comments.length, 1);
  assert.match(response.body.data.uniqueIdentifierNumber, /^VT-202605-/);
}

async function testItemDetailHidesStorageKeys() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const documentId = new mongoose.Types.ObjectId();
  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    items: [
      {
        itemKey: "EPF",
        itemLabel: "EPF Proof",
        applicable: true,
        status: "Submitted",
        reviewStatus: "Pending",
        documentId
      }
    ]
  });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    _id: documentId,
    documentSubType: "EPF",
    s3Key: "secret/current",
    s3QuarantineKey: "secret/quarantine"
  });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}/items/EPF/detail`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
  assert.equal("s3Key" in response.body.data.currentDocument, false);
  assert.equal("s3QuarantineKey" in response.body.data.currentDocument, false);
  assert.equal("s3Key" in response.body.data.documentVersions[0], false);
  assert.equal("s3QuarantineKey" in response.body.data.documentVersions[0], false);
  assert.match(response.body.data.activityDescription, /monthly epf challan/i);
}

async function testItemDetailReturnsUsefulEsicDescription() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id, applicableCompliances: { epf: false, esic: true, pt: false, lwf: false, clra: false, posh: false } });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    items: [
      {
        itemKey: "ESIC",
        itemLabel: "ESIC Proof",
        applicable: true,
        status: "Pending",
        reviewStatus: "Pending",
        naApprovalStatus: "Pending"
      }
    ]
  });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}/items/ESIC/detail`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
  assert.match(response.body.data.activityDescription, /monthly esic contribution/i);
}

async function testVendorContactCanViewOwnItemDetail() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}/items/EPF/detail`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
}

async function testVendorContactGets404ForAnotherVendorsItemDetail() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: otherVendor._id });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}/items/EPF/detail`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 404);
}

async function testCompletionDateCanBeUpdatedByAllowedUser() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .patch(`/api/v1/submissions/${submission._id.toString()}/items/EPF/completion`)
    .set("Authorization", authHeader(officer))
    .send({ completionDate: "2026-05-18" });

  assert.equal(response.status, 200);
  assert.ok(response.body.data.items[0].completionDate);
  assert.ok(state.auditLogs.some((entry) => entry.action === "SUBMISSION_ITEM_COMPLETION_UPDATED"));
}

async function testVendorContactCanAddComment() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/items/EPF/comments`)
    .set("Authorization", authHeader(vendorUser))
    .send({ comment: "Uploaded the corrected proof and sharing the latest context." });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.items[0].comments.length, 1);
}

async function testComplianceAdminCanAddComment() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const officer = createUserRecord({ role: "compliance_officer", orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/items/EPF/comments`)
    .set("Authorization", authHeader(officer))
    .send({ comment: "Please confirm the payment period before we review again." });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.items[0].comments.length, 1);
}

async function testViewerCannotAddComment() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post(`/api/v1/submissions/${submission._id.toString()}/items/EPF/comments`)
    .set("Authorization", authHeader(viewer))
    .send({ comment: "This should not be allowed." });

  assert.equal(response.status, 403);
}

async function testUnknownItemKeyReturns404() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .get(`/api/v1/submissions/${submission._id.toString()}/items/ESIC/detail`)
    .set("Authorization", authHeader(viewer));

  assert.equal(response.status, 404);
}

async function testVendorContactCanResolveOwnMonthlyFilingItem() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });

  const response = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.submissionId, submission._id.toString());
  assert.equal(response.body.data.route, `/monthly-compliance/${submission._id.toString()}/items/EPF`);
}

async function testResolverCreatesMissingMonthlySubmissionSafely() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({
    orgId: org._id,
    applicableCompliances: { epf: true, esic: true, pt: false, lwf: false, clra: false, posh: false }
  });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC", "PT"] });

  const response = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.created, true);
  assert.equal(state.submissions.length, 1);
}

async function testResolverDoesNotDuplicateExistingSubmission() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });

  const first = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });
  const second = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(state.submissions.length, 1);
  assert.equal(second.body.data.created, false);
}

async function testResolverIncludesConfiguredApplicableItems() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({
    orgId: org._id,
    applicableCompliances: { epf: true, esic: true, pt: true, lwf: false, clra: false, posh: false }
  });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC", "PT", "LWF"] });

  const response = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(response.status, 200);
  const itemKeys = state.submissions[0].items.map((item) => item.itemKey);
  assert.deepEqual(itemKeys, ["EPF", "ESIC", "PT"]);
}

async function testVendorContactCannotResolveAnotherVendorsFiling() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({
    orgId: org._id,
    vendorName: "Own Vendor",
    applicableCompliances: { epf: false, esic: false, pt: false, lwf: false, clra: false, posh: false }
  });
  const otherVendor = createVendorRecord({
    orgId: org._id,
    vendorName: "Other Vendor",
    applicableCompliances: { epf: true, esic: true, pt: false, lwf: false, clra: false, posh: false }
  });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC"] });

  const response = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      vendorId: otherVendor._id.toString(),
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.configured, false);
  assert.equal(state.submissions.length, 0);
}

async function testUnsupportedPeriodicitiesReturnClearUnsupportedResponse() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id, applicableCompliances: { epf: true, esic: true, pt: false, lwf: true, clra: false, posh: true } });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC", "LWF", "POSH"] });

  const halfYearly = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({ itemKey: "LWF", periodType: "HalfYearly", year: 2026, half: "H1" });
  const annual = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({ itemKey: "POSH", periodType: "Annual", year: 2026 });

  assert.equal(halfYearly.status, 200);
  assert.equal(halfYearly.body.data.supported, false);
  assert.match(halfYearly.body.message, /not enabled in this MVP configuration/i);
  assert.equal(annual.status, 200);
  assert.equal(annual.body.data.supported, false);
}

async function testInvalidResolverItemKeyFails() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      itemKey: "INVALID",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(response.status, 400);
}

async function testResolverIgnoresOrgIdFromBody() {
  const org = createOrg("Org A");
  const otherOrg = createOrg("Org B");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC"] });

  const response = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      orgId: otherOrg._id.toString(),
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(response.status, 200);
  assert.equal(state.submissions[0].orgId.toString(), org._id.toString());
}

async function testResolverAuditLogsCreatedForResolveAndCreate() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });
  createSettingsRecord({ orgId: org._id, defaultComplianceItems: ["EPF", "ESIC"] });

  const response = await request(app)
    .post("/api/v1/vendor-filing/resolve")
    .set("Authorization", authHeader(vendorUser))
    .send({
      itemKey: "EPF",
      periodType: "Monthly",
      year: 2026,
      month: 5
    });

  assert.equal(response.status, 200);
  const actions = state.auditLogs.map((entry) => entry.action);
  assert.ok(actions.includes("VENDOR_FILING_SUBMISSION_CREATED"));
  assert.ok(actions.includes("VENDOR_FILING_RESOLVED"));
}

async function testNoWorkerRouteModelFileCreated() {
  const workerFilePath = path.join(process.cwd(), "server", "models", "Worker.js");
  assert.equal(fs.existsSync(workerFilePath), false);
  assert.equal(require("../models").Worker, undefined);
}

async function main() {
  installMocks();

  await runTest("/submissions/pending route is not treated as :id", testPendingRouteNotTreatedAsId);
  await runTest("/submissions/generate route is not treated as :id", testGenerateRouteNotTreatedAsId);
  await runTest("admin can generate submissions for active vendors", testAdminCanGenerateSubmissionsForActiveVendors);
  await runTest("duplicate vendor+month submission is not created", testDuplicateVendorMonthSubmissionNotCreated);
  await runTest("generated items[] excludes non-applicable compliances", testGeneratedItemsExcludeNonApplicableCompliances);
  await runTest("declaration is separate from items[]", testDeclarationSeparateFromItems);
  await runTest("viewer can list/read submissions", testViewerCanListReadSubmissions);
  await runTest("submissions list returns pagination metadata", testSubmissionsListReturnsPaginationMetadata);
  await runTest("page/limit are applied server-side", testPageLimitAppliedServerSide);
  await runTest("filters still work with pagination", testFiltersWorkWithPagination);
  await runTest("vendor_contact only sees own submissions in list", testVendorContactOnlySeesOwnSubmissionsList);
  await runTest("unknown query params are rejected", testUnknownQueryParamsRejected);
  await runTest("array/object page query params are rejected", testArrayPageQueryRejected);
  await runTest("max limit is enforced", testMaxLimitEnforced);
  await runTest("vendor_contact can read own vendor submission", testVendorContactCanReadOwnSubmission);
  await runTest("vendor_contact gets 404 for another vendor submission", testVendorContactGets404ForAnotherSubmission);
  await runTest("vendor_contact cannot review items", testVendorContactCannotReviewItems);
  await runTest("compliance_officer can review an item", testComplianceOfficerCanReviewItem);
  await runTest("rejection requires rejectionReason", testRejectionRequiresRejectionReason);
  await runTest("NA reason less than 20 chars fails", testNaReasonLessThan20Fails);
  await runTest("same user cannot approve own NA", testSameUserCannotApproveOwnNa);
  await runTest("different compliance user can approve NA", testDifferentComplianceUserCanApproveNa);
  await runTest("declaration snapshot cannot be overwritten", testDeclarationSnapshotCannotBeOverwritten);
  await runTest("item detail endpoint returns enriched detail", testItemDetailReturnsEnrichedDetail);
  await runTest("item detail hides s3Key and s3QuarantineKey", testItemDetailHidesStorageKeys);
  await runTest("item detail returns useful activityDescription for EPF and ESIC", testItemDetailReturnsUsefulEsicDescription);
  await runTest("vendor_contact can view own item detail", testVendorContactCanViewOwnItemDetail);
  await runTest("vendor_contact gets 404 for another vendor item detail", testVendorContactGets404ForAnotherVendorsItemDetail);
  await runTest("completion date can be updated by allowed user", testCompletionDateCanBeUpdatedByAllowedUser);
  await runTest("comment can be added by vendor_contact", testVendorContactCanAddComment);
  await runTest("comment can be added by compliance/admin", testComplianceAdminCanAddComment);
  await runTest("viewer cannot add comment", testViewerCannotAddComment);
  await runTest("unknown itemKey returns 404", testUnknownItemKeyReturns404);
  await runTest("vendor_contact can resolve own monthly filing item", testVendorContactCanResolveOwnMonthlyFilingItem);
  await runTest("resolver creates missing monthly submission safely", testResolverCreatesMissingMonthlySubmissionSafely);
  await runTest("resolver does not duplicate existing submission", testResolverDoesNotDuplicateExistingSubmission);
  await runTest("resolver includes configured applicable items", testResolverIncludesConfiguredApplicableItems);
  await runTest("vendor_contact cannot resolve another vendor filing", testVendorContactCannotResolveAnotherVendorsFiling);
  await runTest("unsupported quarterly half-yearly annual returns clear unsupported response", testUnsupportedPeriodicitiesReturnClearUnsupportedResponse);
  await runTest("invalid resolver itemKey fails", testInvalidResolverItemKeyFails);
  await runTest("resolver ignores orgId from body", testResolverIgnoresOrgIdFromBody);
  await runTest("audit log created for resolver create and resolve", testResolverAuditLogsCreatedForResolveAndCreate);
  await runTest("orgId from body/query is ignored", testOrgIdFromBodyQueryIgnored);
  await runTest("array/object query params are rejected", testArrayObjectQueryParamsRejected);
  await runTest("audit logs are created for submission actions", testAuditLogsCreatedForSubmissionActions);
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
