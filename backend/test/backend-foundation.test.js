const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const request = require("supertest");

require("./testEnv");

const app = require("../app");
const {
  Organisation,
  User,
  RefreshSession,
  Site,
  Vendor,
  MonthlySubmission
} = require("../models");

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

async function testHealthEndpoint() {
  const response = await request(app).get("/api/v1/health");

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.data.status, "ok");
}

async function testUserJsonSanitization() {
  const organisation = new Organisation({ name: "Acme Limited" });
  const user = new User({
    name: "Alice",
    email: "alice@example.com",
    passwordHash: "hashed-password",
    role: "admin",
    orgId: organisation._id,
    mfaSecret: "secret",
    passwordResetToken: "reset-token"
  });

  const json = user.toJSON();

  assert.equal(json.passwordHash, undefined);
  assert.equal(json.mfaSecret, undefined);
  assert.equal(json.passwordResetToken, undefined);
  assert.equal(json.email, "alice@example.com");
}

async function testRefreshSessionTokenHandling() {
  const organisation = new Organisation({ name: "Acme Limited" });
  const user = new User({
    name: "Bob",
    email: "bob@example.com",
    passwordHash: "hashed-password",
    role: "admin",
    orgId: organisation._id
  });

  const session = new RefreshSession({
    userId: user._id,
    orgId: organisation._id,
    tokenHash: "bcrypt-hash-value",
    userAgent: "jest",
    ipAddress: "127.0.0.1",
    expiresAt: new Date(Date.now() + 60_000)
  });

  assert.equal(session.tokenHash, "bcrypt-hash-value");
  assert.equal(RefreshSession.schema.path("refreshToken"), undefined);
  assert.equal(RefreshSession.schema.path("rawToken"), undefined);
  assert.equal(session.toJSON().tokenHash, undefined);
}


async function testMonthlySubmissionItemsAndDeclaration() {
  const organisation = new Organisation({ name: "Acme Limited" });
  const vendor = new Vendor({
    orgId: organisation._id,
    vendorName: "Secure Services",
    vendorType: "Security",
    status: "Active"
  });

  const submission = new MonthlySubmission({
    orgId: organisation._id,
    vendorId: vendor._id,
    month: "2025-06",
    items: [
      { itemKey: "EPF", itemLabel: "EPF Challan", status: "Pending" },
      { itemKey: "ESIC", itemLabel: "ESIC Challan", status: "Submitted" }
    ],
    declaration: {
      status: "Submitted",
      version: "v1.0",
      snapshot: {
        authorisedSignatory: "Vendor Signatory"
      }
    }
  });

  assert.equal(submission.items.length, 2);
  assert.equal(submission.getItem("EPF").itemLabel, "EPF Challan");
  assert.equal(submission.getItem("ESIC").status, "Submitted");
  assert.ok(submission.declaration);
  assert.equal(submission.declaration.status, "Submitted");
  assert.equal(submission.declaration.documentId, null);
}

async function testSiteCompoundUniqueness() {
  const indexes = Site.schema.indexes();
  const compoundUniqueIndex = indexes.find(
    ([fields, options]) =>
      fields.orgId === 1 &&
      fields.name === 1 &&
      options &&
      options.unique === true
  );

  assert.ok(compoundUniqueIndex);
}

async function testNoRefreshTokenOnUserModel() {
  assert.equal(User.schema.path("refreshToken"), undefined);
  assert.equal(User.schema.path("tokenHash"), undefined);
}

async function testAllSchemasUseTimestamps() {
  const models = [
    Organisation,
    require("../models").OrgSettings,
    User,
    RefreshSession,
    Site,
    Vendor,
    MonthlySubmission,
    require("../models").Document,
    require("../models").Deficiency,
    require("../models").AuditLog,
    require("../models").NotificationLog
  ];

  models.forEach((model) => {
    assert.equal(model.schema.options.timestamps, true, `${model.modelName} should enable timestamps`);
  });
}

async function testWorkerModelAbsent() {
  const workerFilePath = path.join(process.cwd(), "backend", "models", "Worker.js");

  assert.equal(require("../models").Worker, undefined);
  assert.equal(fs.existsSync(workerFilePath), false);
}

async function main() {
  await runTest("GET /api/v1/health returns healthy response", testHealthEndpoint);
  await runTest("User JSON excludes sensitive fields", testUserJsonSanitization);
  await runTest("RefreshSession stores tokenHash and has no raw token field", testRefreshSessionTokenHandling);
  await runTest("MonthlySubmission supports multiple items[] and separate declaration", testMonthlySubmissionItemsAndDeclaration);
  await runTest("Site schema defines compound uniqueness on orgId and name", testSiteCompoundUniqueness);
  await runTest("User model does not define refreshToken fields", testNoRefreshTokenOnUserModel);
  await runTest("All requested schemas enable timestamps", testAllSchemasUseTimestamps);
  await runTest("Worker model file is not created", testWorkerModelAbsent);

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

main().catch(async (error) => {
  console.error(error);
  process.exit(1);
});
