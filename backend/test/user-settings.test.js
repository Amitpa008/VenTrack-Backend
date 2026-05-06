const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const { privateKey } = require("./testEnv");
const app = require("../app");
const { User, Vendor, OrgSettings, AuditLog, Organisation } = require("../models");
const { signAccessToken } = require("../services/authService");

const originalMethods = {
  userFindById: User.findById,
  userFind: User.find,
  userFindOne: User.findOne,
  userCountDocuments: User.countDocuments,
  userSave: User.prototype.save,
  vendorFindOne: Vendor.findOne,
  settingsFindOne: OrgSettings.findOne,
  settingsSave: OrgSettings.prototype.save,
  auditCreate: AuditLog.create
};

const state = {
  users: [],
  vendors: [],
  settings: [],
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

  return Object.entries(filter).every(([key, value]) => {
    if (key === "$or") {
      return value.some((entry) => matchesFilter(doc, entry));
    }

    return compareValues(doc[key], value);
  });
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
  User.findOne = (filter) => createSingleQuery(state.users.find((entry) => matchesFilter(entry, filter)) || null);
  User.countDocuments = async (filter) => state.users.filter((entry) => matchesFilter(entry, filter)).length;
  User.prototype.save = async function saveUser() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();

    const index = state.users.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.users.push(this);
    } else {
      state.users[index] = this;
    }

    return this;
  };

  Vendor.findOne = (filter) => createSingleQuery(state.vendors.find((entry) => matchesFilter(entry, filter)) || null);

  OrgSettings.findOne = (filter) => createSingleQuery(state.settings.find((entry) => matchesFilter(entry, filter)) || null);
  OrgSettings.prototype.save = async function saveSettings() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();

    const index = state.settings.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.settings.push(this);
    } else {
      state.settings[index] = this;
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
  User.find = originalMethods.userFind;
  User.findOne = originalMethods.userFindOne;
  User.countDocuments = originalMethods.userCountDocuments;
  User.prototype.save = originalMethods.userSave;
  Vendor.findOne = originalMethods.vendorFindOne;
  OrgSettings.findOne = originalMethods.settingsFindOne;
  OrgSettings.prototype.save = originalMethods.settingsSave;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
  state.vendors.length = 0;
  state.settings.length = 0;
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
    phoneNumber: overrides.phoneNumber || null,
    passwordHash: overrides.passwordHash || "hashed",
    role: overrides.role || "admin",
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId || null,
    isActive: overrides.isActive ?? true,
    lockedUntil: overrides.lockedUntil || null,
    passwordResetExpiry: overrides.passwordResetExpiry || null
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
    siteIds: [],
    status: overrides.status || "Active",
    riskScore: 0,
    riskLevel: "Low",
    manualCriticality: "None",
    applicableCompliances: {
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

function createSettingsRecord(overrides = {}) {
  const org = overrides.org || createOrg("Settings Org");
  const settings = new OrgSettings({
    orgId: overrides.orgId || org._id,
    monthlyComplianceDueDay: overrides.monthlyComplianceDueDay || 15,
    proofReminderDaysBeforeDue: overrides.proofReminderDaysBeforeDue || 7,
    documentExpiryAlertThresholdDays: overrides.documentExpiryAlertThresholdDays || 30,
    autoGenerateSubmissions: overrides.autoGenerateSubmissions ?? true,
    defaultComplianceItems: overrides.defaultComplianceItems || ["EPF", "ESIC"],
    declarationRequired: overrides.declarationRequired ?? true,
    workersModuleEnabled: overrides.workersModuleEnabled ?? false,
    deficiencyAutoEscalateAfterDays: overrides.deficiencyAutoEscalateAfterDays || 14,
    timezone: overrides.timezone || "Asia/Kolkata",
    notificationLogRetentionDays: overrides.notificationLogRetentionDays || 90
  });

  state.settings.push(settings);
  return settings;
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

async function testAdminCanCreateUser() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });

  const response = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Created User",
      email: "newuser@example.com",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.email, "newuser@example.com");
}

async function testPhoneNumberCreateUpdateAndTokenSafety() {
  const org = createOrg("Org A");
  const admin = createUserRecord({
    role: "admin",
    orgId: org._id,
    email: "admin@example.com",
    phoneNumber: "+91 98765-43210"
  });

  const createWithPhone = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Phone User",
      email: "phoneuser@example.com",
      phoneNumber: "+91 98765-43210",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  const createWithoutPhone = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "No Phone User",
      email: "nophone@example.com",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  const invalidPhoneFormat = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Bad Phone User",
      email: "badphone@example.com",
      phoneNumber: "abc123",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  const invalidPhoneShape = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Bad Phone Shape User",
      email: "badphoneshape@example.com",
      phoneNumber: { value: "123" },
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  assert.equal(createWithPhone.status, 201);
  assert.equal(createWithPhone.body.data.phoneNumber, "+91 98765-43210");
  assert.equal(createWithPhone.body.data.passwordHash, undefined);
  assert.equal(createWithPhone.body.data.mfaSecret, undefined);
  assert.equal(createWithPhone.body.data.passwordResetToken, undefined);

  assert.equal(createWithoutPhone.status, 201);
  assert.equal(createWithoutPhone.body.data.phoneNumber, null);

  assert.equal(invalidPhoneFormat.status, 400);
  assert.equal(invalidPhoneShape.status, 400);

  const createdUserId = createWithPhone.body.data._id;
  const updatePhone = await request(app)
    .patch(`/api/v1/users/${createdUserId}`)
    .set("Authorization", authHeader(admin))
    .send({
      phoneNumber: "+1 555-123-4567"
    });

  assert.equal(updatePhone.status, 200);
  assert.equal(updatePhone.body.data.phoneNumber, "+1 555-123-4567");

  const detailResponse = await request(app)
    .get(`/api/v1/users/${createdUserId}`)
    .set("Authorization", authHeader(admin));

  assert.equal(detailResponse.status, 200);
  assert.equal(detailResponse.body.data.phoneNumber, "+1 555-123-4567");
  assert.equal(detailResponse.body.data.passwordHash, undefined);
  assert.equal(detailResponse.body.data.mfaSecret, undefined);
  assert.equal(detailResponse.body.data.passwordResetToken, undefined);
  assert.equal(detailResponse.body.data.failedLoginCount, undefined);
  assert.equal(detailResponse.body.data.lockedUntil, undefined);

  const decodedToken = jwt.decode(signAccessToken(admin, new mongoose.Types.ObjectId()));
  assert.equal(decodedToken.phoneNumber, undefined);
}

async function testViewerCannotCreateUser() {
  const org = createOrg("Org A");
  const viewer = createUserRecord({ role: "viewer", orgId: org._id });

  const response = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(viewer))
    .send({
      name: "Blocked",
      email: "blocked@example.com",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  assert.equal(response.status, 403);
}

async function testVendorContactCannotAccessUserList() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const vendorUser = createUserRecord({ role: "vendor_contact", orgId: org._id, vendorId: vendor._id });

  const response = await request(app).get("/api/v1/users").set("Authorization", authHeader(vendorUser));
  assert.equal(response.status, 403);
}

async function testOrgIdIgnoredAndPasswordHashNotReturnedAndCannotSetDirectly() {
  const org = createOrg("Org A");
  const otherOrg = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });

  const response = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Scoped User",
      email: "scoped@example.com",
      role: "viewer",
      orgId: otherOrg._id.toString(),
      temporaryPassword: "TempPass123!"
    });

  const badResponse = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Bad User",
      email: "bad@example.com",
      role: "viewer",
      passwordHash: "directly-set",
      temporaryPassword: "TempPass123!"
    });

  assert.equal(response.status, 201);
  assert.equal(response.body.data.orgId, org._id.toString());
  assert.equal(response.body.data.passwordHash, undefined);
  assert.equal(badResponse.status, 400);
}

async function testVendorRoleRules() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const vendor = createVendorRecord({ orgId: org._id });
  const otherOrg = createOrg("Org B");
  const otherVendor = createVendorRecord({ orgId: otherOrg._id, vendorName: "Foreign Vendor" });

  const missingVendor = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Vendor Contact Missing",
      email: "missingvendor@example.com",
      role: "vendor_contact",
      temporaryPassword: "TempPass123!"
    });

  const nonVendorWithVendorId = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Viewer With Vendor",
      email: "viewervendor@example.com",
      role: "viewer",
      vendorId: vendor._id.toString(),
      temporaryPassword: "TempPass123!"
    });

  const foreignVendor = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Foreign Vendor Contact",
      email: "foreignvendor@example.com",
      role: "vendor_contact",
      vendorId: otherVendor._id.toString(),
      temporaryPassword: "TempPass123!"
    });

  const validVendorContact = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Valid Vendor Contact",
      email: "validvendor@example.com",
      role: "vendor_contact",
      vendorId: vendor._id.toString(),
      temporaryPassword: "TempPass123!"
    });

  assert.equal(missingVendor.status, 400);
  assert.equal(nonVendorWithVendorId.status, 400);
  assert.equal(foreignVendor.status, 400);
  assert.equal(validVendorContact.status, 201);
}

async function testEmailLowercaseDuplicateAndOrgScopedList() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: orgA._id, email: "admin@example.com" });
  createUserRecord({ role: "viewer", orgId: orgB._id, email: "other@example.com" });

  const createResponse = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Uppercase Email",
      email: "UPPER@EXAMPLE.COM",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  const duplicateResponse = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Duplicate",
      email: "upper@example.com",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  const listResponse = await request(app).get("/api/v1/users").set("Authorization", authHeader(admin));

  assert.equal(createResponse.status, 201);
  assert.equal(createResponse.body.data.email, "upper@example.com");
  assert.equal(duplicateResponse.status, 409);
  assert.ok(listResponse.body.data.every((entry) => entry.orgId === orgA._id.toString()));
}

async function testUserValidationAndDeactivationRules() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com", name: "Only Admin" });
  const otherAdmin = createUserRecord({ role: "admin", orgId: org._id, email: "otheradmin@example.com", name: "Other Admin" });
  const target = createUserRecord({
    role: "viewer",
    orgId: org._id,
    email: "target@example.com",
    lockedUntil: new Date(),
    passwordResetExpiry: new Date()
  });

  const unknownFieldResponse = await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Unknown",
      email: "unknown@example.com",
      role: "viewer",
      temporaryPassword: "TempPass123!",
      extraField: "nope"
    });

  const arrayQueryResponse = await request(app)
    .get("/api/v1/users?role=viewer&role=admin")
    .set("Authorization", authHeader(admin));

  const detailResponse = await request(app)
    .get(`/api/v1/users/${target._id.toString()}`)
    .set("Authorization", authHeader(admin));

  const deactivateTarget = await request(app)
    .patch(`/api/v1/users/${target._id.toString()}/status`)
    .set("Authorization", authHeader(admin))
    .send({ isActive: false });

  const deactivateSelfAllowed = await request(app)
    .patch(`/api/v1/users/${admin._id.toString()}/status`)
    .set("Authorization", authHeader(admin))
    .send({ isActive: false });

  admin.isActive = true;
  otherAdmin.isActive = false;
  const deactivateOnlyAdminBlocked = await request(app)
    .patch(`/api/v1/users/${admin._id.toString()}/status`)
    .set("Authorization", authHeader(admin))
    .send({ isActive: false });

  assert.equal(unknownFieldResponse.status, 400);
  assert.equal(arrayQueryResponse.status, 400);
  assert.equal(detailResponse.status, 200);
  assert.equal(detailResponse.body.data.lockedUntil, undefined);
  assert.equal(detailResponse.body.data.passwordResetExpiry, undefined);
  assert.equal(deactivateTarget.status, 200);
  assert.equal(deactivateTarget.body.data.isActive, false);
  assert.equal(deactivateSelfAllowed.status, 200);
  assert.equal(deactivateOnlyAdminBlocked.status, 400);
}

async function testSettingsGetCreatesDefaultsAndPatchUpdatesSafeFields() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });

  const getResponse = await request(app).get("/api/v1/settings").set("Authorization", authHeader(admin));
  const patchResponse = await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({
      monthlyComplianceDueDay: 10,
      proofReminderDaysBeforeDue: 5,
      documentExpiryAlertThresholdDays: 20,
      autoGenerateSubmissions: false,
      defaultComplianceItems: ["EPF", "PT"],
      deficiencyAutoEscalateAfterDays: 9,
      timezone: "Asia/Kolkata",
      notificationLogRetentionDays: 120
    });

  assert.equal(getResponse.status, 200);
  assert.equal(state.settings.length, 1);
  assert.equal(getResponse.body.data.declarationRequired, true);
  assert.equal(patchResponse.status, 200);
  assert.equal(patchResponse.body.data.monthlyComplianceDueDay, 10);
  assert.deepEqual(patchResponse.body.data.defaultComplianceItems, ["EPF", "PT"]);
}

async function testSettingsValidationRules() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });
  createSettingsRecord({ orgId: org._id });

  const disableDeclaration = await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({ declarationRequired: false });

  const enableWorkers = await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({ workersModuleEnabled: true });

  const badItems = await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({ defaultComplianceItems: ["EPF", "Declaration"] });

  const badTimezone = await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({ timezone: "Mars/Olympus" });

  const badDueDay = await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({ monthlyComplianceDueDay: 31 });

  const unknownField = await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({ unsafeField: true });

  assert.equal(disableDeclaration.status, 400);
  assert.equal(enableWorkers.status, 400);
  assert.equal(badItems.status, 400);
  assert.equal(badTimezone.status, 400);
  assert.equal(badDueDay.status, 400);
  assert.equal(unknownField.status, 400);
}

async function testAuditLogsAndNoWorkerFile() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id, email: "admin@example.com" });
  const target = createUserRecord({ role: "viewer", orgId: org._id, email: "target@example.com" });

  await request(app)
    .post("/api/v1/users")
    .set("Authorization", authHeader(admin))
    .send({
      name: "Created",
      email: "created@example.com",
      role: "viewer",
      temporaryPassword: "TempPass123!"
    });

  await request(app)
    .patch(`/api/v1/users/${target._id.toString()}`)
    .set("Authorization", authHeader(admin))
    .send({ name: "Updated Target" });

  await request(app)
    .patch(`/api/v1/users/${target._id.toString()}/status`)
    .set("Authorization", authHeader(admin))
    .send({ isActive: false });

  await request(app)
    .patch("/api/v1/settings")
    .set("Authorization", authHeader(admin))
    .send({ monthlyComplianceDueDay: 12 });

  const actions = state.auditLogs.map((entry) => entry.action);
  assert.ok(actions.includes("USER_CREATED"));
  assert.ok(actions.includes("USER_UPDATED"));
  assert.ok(actions.includes("USER_STATUS_CHANGED"));
  assert.ok(actions.includes("SETTINGS_UPDATED"));

  const workerModelPath = path.join(process.cwd(), "server", "models", "Worker.js");
  const workerRoutePath = path.join(process.cwd(), "server", "routes", "workerRoutes.js");
  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function main() {
  installMocks();

  await runTest("admin can create user", testAdminCanCreateUser);
  await runTest("phoneNumber create/update is supported and phoneNumber stays out of access tokens", testPhoneNumberCreateUpdateAndTokenSafety);
  await runTest("viewer cannot create user", testViewerCannotCreateUser);
  await runTest("vendor_contact cannot access user list", testVendorContactCannotAccessUserList);
  await runTest("orgId from body is ignored, passwordHash hidden, and client cannot set passwordHash", testOrgIdIgnoredAndPasswordHashNotReturnedAndCannotSetDirectly);
  await runTest("vendor_contact user requires vendorId and non-vendor_contact cannot have vendorId and vendor must match org", testVendorRoleRules);
  await runTest("email is lowercased, duplicate email fails, and user list is org-scoped", testEmailLowercaseDuplicateAndOrgScopedList);
  await runTest("user unknown fields/query arrays rejected and deactivation rules enforced", testUserValidationAndDeactivationRules);
  await runTest("settings GET creates defaults and PATCH updates safe fields", testSettingsGetCreatesDefaultsAndPatchUpdatesSafeFields);
  await runTest("settings validation rules are enforced", testSettingsValidationRules);
  await runTest("audit logs are created for user/settings actions and no Worker file exists", testAuditLogsAndNoWorkerFile);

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
