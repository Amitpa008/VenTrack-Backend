const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const mongoose = require("mongoose");

const { privateKey } = require("./testEnv");

const app = require("../app");
const { User, Vendor, Site, AuditLog, Organisation } = require("../models");

const originalMethods = {
  userFindById: User.findById,
  userCountDocuments: User.countDocuments,
  vendorFind: Vendor.find,
  vendorFindOne: Vendor.findOne,
  vendorCountDocuments: Vendor.countDocuments,
  vendorSave: Vendor.prototype.save,
  siteFind: Site.find,
  siteFindOne: Site.findOne,
  siteCountDocuments: Site.countDocuments,
  siteSave: Site.prototype.save,
  auditCreate: AuditLog.create
};

const state = {
  users: [],
  vendors: [],
  sites: [],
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

    if ("$ne" in expected) {
      return String(actual) !== String(expected.$ne);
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
  const working = [...items];
  let skipCount = 0;
  let limitCount = working.length;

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
      skipCount = value;
      return this;
    },
    limit(value) {
      limitCount = value;
      return this;
    },
    lean: async () => cloneArray(working.slice(skipCount, skipCount + limitCount))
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
  User.countDocuments = async (filter) => state.users.filter((entry) => matchesFilter(entry, filter)).length;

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

  Vendor.find = (filter) => createLeanQuery(state.vendors.filter((entry) => matchesFilter(entry, filter)));
  Vendor.findOne = (filter) => createSingleQuery(state.vendors.find((entry) => matchesFilter(entry, filter)) || null);
  Vendor.countDocuments = async (filter) => state.vendors.filter((entry) => matchesFilter(entry, filter)).length;

  Site.prototype.save = async function saveSite() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();

    const index = state.sites.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.sites.push(this);
    } else {
      state.sites[index] = this;
    }

    return this;
  };

  Site.find = (filter) => createLeanQuery(state.sites.filter((entry) => matchesFilter(entry, filter)));
  Site.findOne = (filter) => createSingleQuery(state.sites.find((entry) => matchesFilter(entry, filter)) || null);
  Site.countDocuments = async (filter) => state.sites.filter((entry) => matchesFilter(entry, filter)).length;

  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };
}

function restoreMocks() {
  User.findById = originalMethods.userFindById;
  User.countDocuments = originalMethods.userCountDocuments;
  Vendor.find = originalMethods.vendorFind;
  Vendor.findOne = originalMethods.vendorFindOne;
  Vendor.countDocuments = originalMethods.vendorCountDocuments;
  Vendor.prototype.save = originalMethods.vendorSave;
  Site.find = originalMethods.siteFind;
  Site.findOne = originalMethods.siteFindOne;
  Site.countDocuments = originalMethods.siteCountDocuments;
  Site.prototype.save = originalMethods.siteSave;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
  state.vendors.length = 0;
  state.sites.length = 0;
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

function createSiteRecord(overrides = {}) {
  const org = overrides.org || createOrg("Site Org");
  const site = new Site({
    name: overrides.name || "Site A",
    orgId: overrides.orgId || org._id,
    state: overrides.state || "Maharashtra",
    city: overrides.city || "Mumbai",
    isActive: overrides.isActive ?? true
  });
  site.createdAt = new Date();
  site.updatedAt = new Date();
  state.sites.push(site);
  return site;
}

function createVendorRecord(overrides = {}) {
  const org = overrides.org || createOrg("Vendor Org");
  const vendor = new Vendor({
    orgId: overrides.orgId || org._id,
    vendorName: overrides.vendorName || "Vendor A",
    legalName: overrides.legalName || "Vendor A Private Limited",
    vendorType: overrides.vendorType || "Security",
    siteIds: overrides.siteIds || [],
    departmentOwner: overrides.departmentOwner || null,
    complianceOwner: overrides.complianceOwner || null,
    natureOfWork: overrides.natureOfWork || "Facility support",
    workerCountRange: overrides.workerCountRange || "11-20",
    contractStartDate: overrides.contractStartDate || null,
    contractEndDate: overrides.contractEndDate || null,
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
    },
    notes: overrides.notes || ""
  });

  vendor.createdAt = new Date();
  vendor.updatedAt = new Date();
  state.vendors.push(vendor);
  return vendor;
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

async function testAdminCanCreateVendor() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const site = createSiteRecord({ orgId: org._id, name: "Mumbai HO" });
  const deptOwner = createUserRecord({ role: "viewer", orgId: org._id, email: "dept@example.com" });
  const complianceOwner = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "comp@example.com" });

  const response = await request(app)
    .post("/api/v1/vendors")
    .set("Authorization", authHeader(admin))
    .send({
      vendorName: "Secure Services",
      vendorType: "Security",
      siteIds: [site._id.toString()],
      departmentOwner: deptOwner._id.toString(),
      complianceOwner: complianceOwner._id.toString(),
      manualCriticality: "High"
    });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.orgId, org._id.toString());
}

async function testViewerCannotCreateVendor() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });
  const response = await request(app)
    .post("/api/v1/vendors")
    .set("Authorization", authHeader(viewer))
    .send({ vendorName: "Nope Vendor" });

  assert.equal(response.status, 403);
}

async function testOrgIdFromRequestBodyIsIgnoredOverwritten() {
  const org = createOrg("Org A");
  const otherOrg = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const site = createSiteRecord({ orgId: org._id, name: "Pune Plant" });

  const response = await request(app)
    .post("/api/v1/vendors")
    .set("Authorization", authHeader(admin))
    .send({
      orgId: otherOrg._id.toString(),
      vendorName: "Scoped Vendor",
      vendorType: "Security",
      siteIds: [site._id.toString()]
    });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.orgId, org._id.toString());
}

async function testVendorUnknownFieldsRejected() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app)
    .post("/api/v1/vendors")
    .set("Authorization", authHeader(admin))
    .send({
      vendorName: "Vendor X",
      unexpected: "field"
    });

  assert.equal(response.status, 400);
}

async function testRiskLevelCannotBeSetDirectly() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const response = await request(app)
    .post("/api/v1/vendors")
    .set("Authorization", authHeader(admin))
    .send({
      vendorName: "Vendor X",
      riskLevel: "Critical"
    });

  assert.equal(response.status, 400);
}

async function testSiteIdsMustBelongToSameOrg() {
  const org = createOrg("Org A");
  const otherOrg = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const foreignSite = createSiteRecord({ orgId: otherOrg._id, name: "Other Site" });

  const response = await request(app)
    .post("/api/v1/vendors")
    .set("Authorization", authHeader(admin))
    .send({
      vendorName: "Vendor X",
      siteIds: [foreignSite._id.toString()]
    });

  assert.equal(response.status, 400);
}

async function testVendorContactCanReadOwnVendor() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });

  const response = await request(app)
    .get(`/api/v1/vendors/${vendor._id.toString()}`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 200);
  assert.equal(response.body.data._id, vendor._id.toString());
}

async function testVendorContactCannotListAllVendors() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  createVendorRecord({ orgId: org._id, vendorName: "Other Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });

  const response = await request(app)
    .get("/api/v1/vendors")
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 403);
  assert.match(response.body.message || "", /vendor directory is not available/i);
}

async function testVendorContactGets404ForAnotherVendor() {
  const org = createOrg("Org A");
  const ownVendor = createVendorRecord({ orgId: org._id, vendorName: "Own Vendor" });
  const otherVendor = createVendorRecord({ orgId: org._id, vendorName: "Other Vendor" });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: ownVendor._id });

  const response = await request(app)
    .get(`/api/v1/vendors/${otherVendor._id.toString()}`)
    .set("Authorization", authHeader(vendorUser));

  assert.equal(response.status, 404);
}

async function testVendorListIsOrgScoped() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: orgA._id });
  createVendorRecord({ orgId: orgA._id, vendorName: "Org A Vendor" });
  createVendorRecord({ orgId: orgB._id, vendorName: "Org B Vendor" });

  const response = await request(app)
    .get("/api/v1/vendors")
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].vendorName, "Org A Vendor");
}

async function testVendorFiltersValidateAgainstHpp() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });

  const response = await request(app)
    .get("/api/v1/vendors")
    .query({ status: ["Active", "Draft"] })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 400);
}

async function testAdminCanCreateSite() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });

  const response = await request(app)
    .post("/api/v1/sites")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Site Alpha",
      city: "Mumbai",
      state: "Maharashtra"
    });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.name, "Site Alpha");
}

async function testDuplicateSiteNameWithinSameOrgFails() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  createSiteRecord({ orgId: org._id, name: "Duplicate Site" });

  const response = await request(app)
    .post("/api/v1/sites")
    .set("Authorization", authHeader(admin))
    .send({ name: "Duplicate Site" });

  assert.equal(response.status, 409);
}

async function testSameSiteNameDifferentOrgAllowed() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: orgB._id });
  createSiteRecord({ orgId: orgA._id, name: "Shared Name" });

  const response = await request(app)
    .post("/api/v1/sites")
    .set("Authorization", authHeader(admin))
    .send({ name: "Shared Name" });

  assert.equal(response.status, 201);
}

async function testSiteCannotBeDeactivatedWhileActiveVendorsMappedUnlessForceTrue() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const site = createSiteRecord({ orgId: org._id, name: "Busy Site", isActive: true });
  createVendorRecord({ orgId: org._id, vendorName: "Mapped Vendor", status: "Active", siteIds: [site._id] });

  const response = await request(app)
    .patch(`/api/v1/sites/${site._id.toString()}/status`)
    .set("Authorization", authHeader(admin))
    .send({ isActive: false });

  assert.equal(response.status, 409);
}

async function testAuditLogCreatedForVendorAndSiteWrites() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const site = createSiteRecord({ orgId: org._id, name: "Audit Site" });

  const vendorResponse = await request(app)
    .post("/api/v1/vendors")
    .set("Authorization", authHeader(admin))
    .send({
      vendorName: "Audit Vendor",
      siteIds: [site._id.toString()]
    });

  assert.equal(vendorResponse.status, 201);

  const siteResponse = await request(app)
    .post("/api/v1/sites")
    .set("Authorization", authHeader(admin))
    .send({ name: "Created Site" });

  assert.equal(siteResponse.status, 201);
  const actions = state.auditLogs.map((entry) => entry.action);
  assert.ok(actions.includes("VENDOR_CREATED"));
  assert.ok(actions.includes("SITE_CREATED"));
}

async function testNoWorkerRouteModelOrFileCreated() {
  const workerFilePath = path.join(process.cwd(), "server", "models", "Worker.js");
  assert.equal(fs.existsSync(workerFilePath), false);
  assert.equal(require("../models").Worker, undefined);
}

async function main() {
  installMocks();

  await runTest("admin can create vendor", testAdminCanCreateVendor);
  await runTest("viewer cannot create vendor", testViewerCannotCreateVendor);
  await runTest("orgId from request body is ignored/overwritten", testOrgIdFromRequestBodyIsIgnoredOverwritten);
  await runTest("vendor unknown fields are rejected", testVendorUnknownFieldsRejected);
  await runTest("riskLevel cannot be set directly by client", testRiskLevelCannotBeSetDirectly);
  await runTest("siteIds must belong to same org", testSiteIdsMustBelongToSameOrg);
  await runTest("vendor_contact cannot list all vendors", testVendorContactCannotListAllVendors);
  await runTest("vendor_contact can read own vendor", testVendorContactCanReadOwnVendor);
  await runTest("vendor_contact gets 404 for another vendor", testVendorContactGets404ForAnotherVendor);
  await runTest("vendor list is org-scoped", testVendorListIsOrgScoped);
  await runTest("vendor filters validate against HPP/array query params", testVendorFiltersValidateAgainstHpp);
  await runTest("admin can create site", testAdminCanCreateSite);
  await runTest("duplicate site name within same org fails", testDuplicateSiteNameWithinSameOrgFails);
  await runTest("same site name in different org is allowed", testSameSiteNameDifferentOrgAllowed);
  await runTest("site cannot be deactivated while active vendors are mapped unless force=true", testSiteCannotBeDeactivatedWhileActiveVendorsMappedUnlessForceTrue);
  await runTest("audit log is created for vendor and site write actions", testAuditLogCreatedForVendorAndSiteWrites);
  await runTest("no Worker route/model/file is created", testNoWorkerRouteModelOrFileCreated);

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
