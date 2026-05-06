const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const { privateKey } = require("./testEnv");
const app = require("../app");
const { User, AuditLog, Organisation } = require("../models");

const originalMethods = {
  userFindById: User.findById,
  auditFind: AuditLog.find,
  auditCreate: AuditLog.create
};

const state = {
  users: [],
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

function compareRegex(actual, expected) {
  return typeof actual === "string" && expected.test(actual);
}

function compareValues(actual, expected) {
  const isPlainObject =
    expected &&
    typeof expected === "object" &&
    !Array.isArray(expected) &&
    Object.getPrototypeOf(expected) === Object.prototype;

  if (expected instanceof RegExp) {
    return compareRegex(actual, expected);
  }

  if (isPlainObject) {
    if ("$in" in expected) {
      const actualValues = Array.isArray(actual) ? actual.map(String) : [String(actual)];
      return expected.$in.map(String).some((candidate) => actualValues.includes(candidate));
    }

    if ("$gte" in expected || "$lte" in expected) {
      const actualTime = actual instanceof Date ? actual.getTime() : new Date(actual).getTime();
      if ("$gte" in expected && actualTime < expected.$gte.getTime()) {
        return false;
      }
      if ("$lte" in expected && actualTime > expected.$lte.getTime()) {
        return false;
      }
      return true;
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
        const leftValue = left[field] instanceof Date ? left[field].getTime() : new Date(left[field]).getTime();
        const rightValue = right[field] instanceof Date ? right[field].getTime() : new Date(right[field]).getTime();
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
  AuditLog.find = (filter) => createLeanQuery(state.auditLogs.filter((entry) => matchesFilter(entry, filter)));
  AuditLog.create = async (payload) => {
    state.auditLogs.push({
      ...payload,
      _id: new mongoose.Types.ObjectId(),
      timestamp: payload.timestamp || new Date()
    });
    return payload;
  };
}

function restoreMocks() {
  User.findById = originalMethods.userFindById;
  AuditLog.find = originalMethods.auditFind;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.users.length = 0;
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

function createAuditRecord(overrides = {}) {
  const org = overrides.org || createOrg("Audit Org");
  const record = {
    _id: new mongoose.Types.ObjectId(),
    orgId: overrides.orgId || org._id,
    actorId: overrides.actorId || new mongoose.Types.ObjectId(),
    actorRole: overrides.actorRole || "admin",
    action: overrides.action || "VENDOR_CREATED",
    entityType: overrides.entityType || "Vendor",
    entityId: overrides.entityId || new mongoose.Types.ObjectId(),
    before: overrides.before ?? null,
    after: overrides.after ?? null,
    ipAddress: overrides.ipAddress || "127.0.0.1",
    timestamp: overrides.timestamp || new Date(),
    createdAt: overrides.createdAt || new Date(),
    updatedAt: overrides.updatedAt || new Date()
  };

  state.auditLogs.push(record);
  return record;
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

async function testAdminCanListAuditLogs() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  createAuditRecord({ orgId: org._id, action: "USER_CREATED" });

  const response = await request(app).get("/api/v1/audit-log").set("Authorization", authHeader(admin));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
}

async function testRestrictedRolesCannotListAuditLogs() {
  const org = createOrg("Org A");
  const compliance = createUserRecord({ role: "compliance_officer", orgId: org._id, email: "co@example.com" });
  const viewer = createUserRecord({ role: "viewer", orgId: org._id, email: "viewer@example.com" });
  const vendor = createUserRecord({ role: "vendor_contact", orgId: org._id, email: "vendor@example.com", vendorId: new mongoose.Types.ObjectId() });

  for (const user of [compliance, viewer, vendor]) {
    const response = await request(app).get("/api/v1/audit-log").set("Authorization", authHeader(user));
    assert.equal(response.status, 403);
  }
}

async function testAuditLogListIsOrgScoped() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  const admin = createUserRecord({ role: "admin", orgId: orgA._id });
  createAuditRecord({ orgId: orgA._id, action: "USER_CREATED" });
  createAuditRecord({ orgId: orgB._id, action: "USER_UPDATED" });

  const response = await request(app).get("/api/v1/audit-log").set("Authorization", authHeader(admin));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].action, "USER_CREATED");
}

async function testAuditLogFiltersWork() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const actorA = new mongoose.Types.ObjectId();
  const actorB = new mongoose.Types.ObjectId();
  const entityId = new mongoose.Types.ObjectId();
  createAuditRecord({
    orgId: org._id,
    actorId: actorA,
    actorRole: "admin",
    entityType: "Vendor",
    entityId,
    action: "VENDOR_CREATED",
    timestamp: new Date("2026-05-02T10:00:00.000Z")
  });
  createAuditRecord({
    orgId: org._id,
    actorId: actorB,
    actorRole: "super_admin",
    entityType: "User",
    action: "USER_UPDATED",
    timestamp: new Date("2026-05-04T10:00:00.000Z")
  });

  const response = await request(app)
    .get("/api/v1/audit-log")
    .query({
      entityType: "Vendor",
      action: "VENDOR_CREATED",
      actorId: actorA.toString(),
      dateFrom: "2026-05-01",
      dateTo: "2026-05-03"
    })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].entityId, entityId.toString());
}

async function testUnknownAndArrayQueryFieldsRejected() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });

  const unknownResponse = await request(app)
    .get("/api/v1/audit-log")
    .query({ unknown: "x" })
    .set("Authorization", authHeader(admin));

  const arrayResponse = await request(app)
    .get("/api/v1/audit-log")
    .query({ action: ["USER_CREATED", "USER_UPDATED"] })
    .set("Authorization", authHeader(admin));

  assert.equal(unknownResponse.status, 400);
  assert.equal(arrayResponse.status, 400);
}

async function testSensitiveKeysAreRedactedDeeply() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  createAuditRecord({
    orgId: org._id,
    before: {
      passwordHash: "hash",
      nested: {
        refreshToken: "abc",
        bankDetails: {
          account: "1234"
        }
      }
    },
    after: {
      profile: {
        secretAnswer: "pet",
        docs: {
          s3Key: "private/key",
          s3QuarantineKey: "quarantine/key"
        }
      }
    }
  });

  const response = await request(app).get("/api/v1/audit-log").set("Authorization", authHeader(admin));
  assert.equal(response.status, 200);
  assert.equal(response.body.data[0].before.passwordHash, "[REDACTED]");
  assert.equal(response.body.data[0].before.nested.refreshToken, "[REDACTED]");
  assert.equal(response.body.data[0].before.nested.bankDetails, "[REDACTED]");
  assert.equal(response.body.data[0].after.profile.secretAnswer, "[REDACTED]");
  assert.equal(response.body.data[0].after.profile.docs.s3Key, "[REDACTED]");
}

async function testExportReturnsCsvAndUsesSameFiltersAndSanitization() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });
  const actorId = new mongoose.Types.ObjectId();
  createAuditRecord({
    orgId: org._id,
    actorId,
    action: "=FORMULA",
    entityType: "Vendor",
    before: { passwordHash: "hash" },
    after: { nested: { tokenValue: "secret" } }
  });
  createAuditRecord({
    orgId: org._id,
    action: "OTHER_ACTION",
    entityType: "User"
  });

  const response = await request(app)
    .get("/api/v1/audit-log/export")
    .query({ actorId: actorId.toString() })
    .set("Authorization", authHeader(admin));

  assert.equal(response.status, 200);
  assert.match(response.headers["content-type"], /text\/csv/);
  assert.match(response.headers["content-disposition"], /attachment; filename="audit-log\.csv"/);
  const lines = csvLines(response.text);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /'=FORMULA/);
  assert.doesNotMatch(lines[1], /hash/);
  assert.doesNotMatch(lines[1], /secret/);
}

async function testExportRowLimitAndAuditLogging() {
  const org = createOrg("Org A");
  const admin = createUserRecord({ role: "admin", orgId: org._id });

  for (let index = 0; index < 5005; index += 1) {
    createAuditRecord({
      orgId: org._id,
      action: `ACTION_${index}`,
      timestamp: new Date(`2026-05-${String((index % 28) + 1).padStart(2, "0")}T00:00:00.000Z`)
    });
  }

  const listBefore = state.auditLogs.length;
  const listResponse = await request(app).get("/api/v1/audit-log").set("Authorization", authHeader(admin));
  assert.equal(listResponse.status, 200);
  assert.equal(state.auditLogs.length, listBefore);

  const exportResponse = await request(app).get("/api/v1/audit-log/export").set("Authorization", authHeader(admin));
  assert.equal(exportResponse.status, 200);
  const lines = csvLines(exportResponse.text);
  assert.equal(lines.length, 5001);
  assert.equal(state.auditLogs.some((entry) => entry.action === "AUDIT_LOG_EXPORTED"), true);
}

async function testNoWorkerFileCreated() {
  const workerModelPath = path.join(__dirname, "..", "server", "models", "Worker.js");
  const workerRoutePath = path.join(__dirname, "..", "server", "routes", "workerRoutes.js");

  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function main() {
  installMocks();

  await runTest("admin can list audit logs", testAdminCanListAuditLogs);
  await runTest("restricted roles cannot list audit logs", testRestrictedRolesCannotListAuditLogs);
  await runTest("audit list is org scoped", testAuditLogListIsOrgScoped);
  await runTest("filters by entityType action actorId and date range work", testAuditLogFiltersWork);
  await runTest("unknown and array query fields are rejected", testUnknownAndArrayQueryFieldsRejected);
  await runTest("sensitive keys are redacted deeply", testSensitiveKeysAreRedactedDeeply);
  await runTest("export returns csv and uses same filters with sanitization", testExportReturnsCsvAndUsesSameFiltersAndSanitization);
  await runTest("export row limit enforced and audit export logged", testExportRowLimitAndAuditLogging);
  await runTest("no worker route or model file created", testNoWorkerFileCreated);

  restoreMocks();

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

main();
