const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { generateKeyPairSync } = require("node:crypto");

require("./testEnv");

const rootDir = path.join(__dirname, "..");

function clearServerCache() {
  Object.keys(require.cache).forEach((cacheKey) => {
    if (cacheKey.includes(`${path.sep}backend${path.sep}`)) {
      delete require.cache[cacheKey];
    }
  });

  mongoose.deleteModel(/.+/);
}

function setBaseEnv(overrides = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.NODE_ENV = overrides.NODE_ENV || "test";
  process.env.PORT = overrides.PORT || "4001";
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/vendortrack-test";
  process.env.FRONTEND_ORIGIN = overrides.FRONTEND_ORIGIN || "http://localhost:3000";
  process.env.JWT_PRIVATE_KEY = overrides.JWT_PRIVATE_KEY || privateKey.export({ type: "pkcs8", format: "pem" });
  process.env.JWT_PUBLIC_KEY = overrides.JWT_PUBLIC_KEY || publicKey.export({ type: "spki", format: "pem" });
  process.env.ACCESS_TOKEN_EXPIRES_IN = "15m";
  process.env.REFRESH_TOKEN_DAYS = "7";
  process.env.COOKIE_SECURE = overrides.COOKIE_SECURE || "false";
  process.env.COOKIE_SAMESITE = overrides.COOKIE_SAMESITE || (process.env.NODE_ENV === "production" ? "None" : "Lax");
  process.env.MFA_ENCRYPTION_KEY = overrides.MFA_ENCRYPTION_KEY || Buffer.alloc(32, 7).toString("base64");
  process.env.MFA_ISSUER = "VendorTrack Test";
  process.env.MFA_TEMP_TOKEN_EXPIRES_IN = "5m";
  process.env.MFA_ENFORCE_REQUIRED_ROLES = overrides.MFA_ENFORCE_REQUIRED_ROLES || "false";
  process.env.SECURITY_ENFORCE_CSP = overrides.SECURITY_ENFORCE_CSP || "false";
  process.env.MAX_UPLOAD_BYTES = overrides.MAX_UPLOAD_BYTES || "10485760";
  process.env.RATE_LIMIT_ENABLED = overrides.RATE_LIMIT_ENABLED || "true";
  process.env.REDIS_URL = overrides.REDIS_URL || "";
}

function loadAppWithEnv(overrides = {}) {
  setBaseEnv(overrides);
  clearServerCache();
  return require("../app");
}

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

async function testSecurityHeadersPresent() {
  const app = loadAppWithEnv();
  const response = await request(app).get("/api/v1/health");

  assert.equal(response.status, 200);
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(response.headers["x-frame-options"], "DENY");
  assert.equal(response.headers["referrer-policy"], "no-referrer");
  assert.match(response.headers["permissions-policy"], /camera=\(\)/);
}

async function testHstsProductionOnly() {
  const prodApp = loadAppWithEnv({ NODE_ENV: "production", COOKIE_SECURE: "true", FRONTEND_ORIGIN: "https://app.example.com" });
  const prodResponse = await request(prodApp).get("/api/v1/health");
  assert.ok(prodResponse.headers["strict-transport-security"]);

  const devApp = loadAppWithEnv({ NODE_ENV: "development" });
  const devResponse = await request(devApp).get("/api/v1/health");
  assert.equal(devResponse.headers["strict-transport-security"], undefined);
}

async function testCorsPolicies() {
  const prodApp = loadAppWithEnv({ NODE_ENV: "production", COOKIE_SECURE: "true", FRONTEND_ORIGIN: "https://app.example.com" });
  const blockedResponse = await request(prodApp).get("/api/v1/health").set("Origin", "https://evil.example.com");
  assert.equal(blockedResponse.status, 403);

  const devApp = loadAppWithEnv({ NODE_ENV: "development", FRONTEND_ORIGIN: "http://localhost:3000" });
  const allowedResponse = await request(devApp).get("/api/v1/health").set("Origin", "http://localhost:3000");
  const deniedResponse = await request(devApp).get("/api/v1/health").set("Origin", "http://localhost:9999");

  assert.equal(allowedResponse.headers["access-control-allow-origin"], "http://localhost:3000");
  assert.equal(deniedResponse.status, 403);
}

async function testJsonBodyLimitAndUnknownRoutes() {
  const app = loadAppWithEnv();
  const largeValue = "x".repeat(120 * 1024);
  const oversizedResponse = await request(app).post("/api/v1/auth/login").send({ email: largeValue, password: "Password123!" });
  const notFoundResponse = await request(app).get("/api/v1/does-not-exist");

  assert.equal(oversizedResponse.status, 413);
  assert.equal(notFoundResponse.status, 404);
  assert.equal(notFoundResponse.body.message, "Route not found");
  assert.ok(notFoundResponse.body.requestId);
}

async function testProductionErrorDoesNotLeakStack() {
  const app = loadAppWithEnv({ NODE_ENV: "production", FRONTEND_ORIGIN: "https://app.example.com", COOKIE_SECURE: "true" });
  const response = await request(app).post("/api/v1/auth/reset-password").set("Origin", "https://app.example.com").send({ token: "bad", newPassword: "weak" });

  assert.equal(response.status, 400);
  assert.equal("stack" in response.body, false);
  assert.equal("details" in response.body, false);
}

function installModelMocks(models) {
  const { User, RefreshSession, Document, Organisation, AuditLog } = models;
  const state = {
    users: [],
    sessions: [],
    documents: [],
    auditLogs: []
  };

  const original = {
    userFindOne: User.findOne,
    userFindById: User.findById,
    userSave: User.prototype.save,
    refreshFindById: RefreshSession.findById,
    refreshSave: RefreshSession.prototype.save,
    refreshUpdateMany: RefreshSession.updateMany,
    documentFindOne: Document.findOne,
    documentFind: Document.find,
    auditCreate: AuditLog.create
  };

  function queryResult(value) {
    return {
      select: async () => value,
      sort: async () => value,
      then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
      catch: (reject) => Promise.resolve(value).catch(reject),
      lean: async () => (Array.isArray(value) ? value.map((entry) => (entry.toObject ? entry.toObject() : { ...entry })) : value?.toObject ? value.toObject() : value)
    };
  }

  User.prototype.save = async function saveUser() {
    const existingIndex = state.users.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (existingIndex === -1) {
      state.users.push(this);
    } else {
      state.users[existingIndex] = this;
    }
    return this;
  };

  RefreshSession.prototype.save = async function saveSession() {
    const existingIndex = state.sessions.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (existingIndex === -1) {
      state.sessions.push(this);
    } else {
      state.sessions[existingIndex] = this;
    }
    return this;
  };

  User.findOne = (filter) => {
    const user = state.users.find((entry) => Object.entries(filter).every(([key, value]) => entry[key] === value)) || null;
    return queryResult(user);
  };

  User.findById = (id) => {
    const user = state.users.find((entry) => entry._id.toString() === id.toString()) || null;
    return queryResult(user);
  };

  RefreshSession.findById = (id) => {
    const session = state.sessions.find((entry) => entry._id.toString() === id.toString()) || null;
    return queryResult(session);
  };

  RefreshSession.updateMany = async () => ({ modifiedCount: 0 });
  Document.findOne = () => queryResult(null);
  Document.find = () => ({ sort: () => ({ lean: async () => [] }), lean: async () => [] });
  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };

  function restore() {
    User.findOne = original.userFindOne;
    User.findById = original.userFindById;
    User.prototype.save = original.userSave;
    RefreshSession.findById = original.refreshFindById;
    RefreshSession.prototype.save = original.refreshSave;
    RefreshSession.updateMany = original.refreshUpdateMany;
    Document.findOne = original.documentFindOne;
    Document.find = original.documentFind;
    AuditLog.create = original.auditCreate;
  }

  return { state, restore, Organisation, User };
}

async function testRateLimitsAndCookieSecurityAndJwt() {
  const app = loadAppWithEnv({ NODE_ENV: "production", FRONTEND_ORIGIN: "https://app.example.com", COOKIE_SECURE: "true" });
  const modelHarness = installModelMocks(require("../models"));
  const { resetRateLimitStore } = require("../services/rateLimitService");
  const { verifyAccessToken } = require("../services/authService");
  const bcrypt = require("bcryptjs");
  try {
    resetRateLimitStore();
    const org = new modelHarness.Organisation({ name: "Org" });
    const user = new modelHarness.User({
      name: "Admin",
      email: "admin@example.com",
      passwordHash: await bcrypt.hash("Password123!", 12),
      role: "admin",
      orgId: org._id,
      isActive: true
    });
    modelHarness.state.users.push(user);

    for (let index = 0; index < 5; index += 1) {
      await request(app).post("/api/v1/auth/login").set("Origin", "https://app.example.com").send({ email: "admin@example.com", password: "wrong" });
    }
    const loginBlocked = await request(app).post("/api/v1/auth/login").set("Origin", "https://app.example.com").send({ email: "admin@example.com", password: "wrong" });
    assert.equal(loginBlocked.status, 429);

    resetRateLimitStore();
    for (let index = 0; index < 5; index += 1) {
      await request(app).post("/api/v1/auth/forgot-password").set("Origin", "https://app.example.com").send({ email: "admin@example.com" });
    }
    const forgotBlocked = await request(app).post("/api/v1/auth/forgot-password").set("Origin", "https://app.example.com").send({ email: "admin@example.com" });
    assert.equal(forgotBlocked.status, 429);

    resetRateLimitStore();
    for (let index = 0; index < 5; index += 1) {
      await request(app).post("/api/v1/auth/mfa/verify").set("Origin", "https://app.example.com").send({ tempToken: "bad-token", code: "123456" });
    }
    const mfaBlocked = await request(app).post("/api/v1/auth/mfa/verify").set("Origin", "https://app.example.com").send({ tempToken: "bad-token", code: "123456" });
    assert.equal(mfaBlocked.status, 429);

    resetRateLimitStore();
    user.failedLoginCount = 0;
    user.lockedUntil = null;
    const successLogin = await request(app).post("/api/v1/auth/login").set("Origin", "https://app.example.com").send({ email: "admin@example.com", password: "Password123!" });
    assert.equal(successLogin.status, 200);
    const setCookieHeader = successLogin.headers["set-cookie"]?.find((entry) => entry.startsWith("refreshToken="));
    assert.match(setCookieHeader, /HttpOnly/i);
    assert.match(setCookieHeader, /SameSite=None/i);
    assert.match(setCookieHeader, /Secure/i);
    assert.match(setCookieHeader, /Path=\/api\/v1\/auth/i);

    const hsToken = jwt.sign(
      { userId: user._id.toString(), orgId: org._id.toString(), role: user.role },
      "not-rsa",
      { algorithm: "HS256", expiresIn: "15m" }
    );
    assert.throws(() => verifyAccessToken(hsToken));
  } finally {
    modelHarness.restore();
  }
}

async function testUploadRateLimitAndDocumentExposure() {
  const app = loadAppWithEnv();
  const models = require("../models");
  const { resetRateLimitStore } = require("../services/rateLimitService");
  const { User, Document, Organisation } = models;
  const original = {
    userFindById: User.findById,
    documentFind: Document.find,
    documentFindOne: Document.findOne,
    documentCountDocuments: Document.countDocuments
  };

  const org = new Organisation({ name: "Org" });
  const user = new User({
    name: "Uploader",
    email: "uploader@example.com",
    passwordHash: "hashed",
    role: "admin",
    orgId: org._id,
    isActive: true
  });

  User.findById = async () => user;
  Document.countDocuments = async () => 1;
  Document.find = () => ({
    sort: () => ({
      skip: () => ({
        limit: () => ({
          lean: async () => [
            {
              _id: new mongoose.Types.ObjectId(),
              fileName: "doc.pdf",
              scanStatus: "Clean",
              s3Key: "hidden",
              s3QuarantineKey: "hidden",
              isDeleted: false,
              isCurrentVersion: true,
              orgId: org._id,
              vendorId: new mongoose.Types.ObjectId(),
              documentType: "Licence",
              documentSubType: "LabourLicence"
            }
          ]
        })
      }),
      lean: async () => [
        {
          _id: new mongoose.Types.ObjectId(),
          fileName: "doc.pdf",
          scanStatus: "Clean",
          s3Key: "hidden",
          s3QuarantineKey: "hidden",
          isDeleted: false,
          isCurrentVersion: true,
          orgId: org._id,
          vendorId: new mongoose.Types.ObjectId(),
          documentType: "Licence",
          documentSubType: "LabourLicence"
        }
      ]
    })
  });
  Document.findOne = () => ({ lean: async () => null, then: (resolve) => Promise.resolve(null).then(resolve) });

  const accessToken = jwt.sign(
    { userId: user._id.toString(), orgId: org._id.toString(), role: user.role, vendorId: null },
    process.env.JWT_PRIVATE_KEY,
    { algorithm: "RS256", expiresIn: "15m" }
  );

  resetRateLimitStore();
  for (let index = 0; index < 20; index += 1) {
    await request(app).post("/api/v1/documents/upload").set("Authorization", `Bearer ${accessToken}`).field("vendorId", new mongoose.Types.ObjectId().toString());
  }
  const blockedUpload = await request(app).post("/api/v1/documents/upload").set("Authorization", `Bearer ${accessToken}`).field("vendorId", new mongoose.Types.ObjectId().toString());
  assert.equal(blockedUpload.status, 429);

  const listResponse = await request(app).get("/api/v1/documents").set("Authorization", `Bearer ${accessToken}`);
  assert.equal(listResponse.status, 200);
  assert.equal(JSON.stringify(listResponse.body).includes("s3Key"), false);
  assert.equal(JSON.stringify(listResponse.body).includes("s3QuarantineKey"), false);

  User.findById = original.userFindById;
  Document.find = original.documentFind;
  Document.findOne = original.documentFindOne;
  Document.countDocuments = original.documentCountDocuments;
}

async function testAuditAndCsvProtection() {
  const auditService = require("../services/auditLogService");
  const { buildCsv } = require("../utils/csv");
  const redacted = auditService.sanitizeAuditLogRow({
    action: "TEST",
    entityType: "User",
    before: { passwordHash: "secret", nested: { tokenValue: "abc" } },
    after: { s3Key: "hidden" }
  });
  const csv = buildCsv([{ key: "value", header: "Value" }], [{ value: "=2+2" }]);

  assert.equal(redacted.before.passwordHash, "[REDACTED]");
  assert.equal(redacted.before.nested.tokenValue, "[REDACTED]");
  assert.equal(redacted.after.s3Key, "[REDACTED]");
  assert.match(csv, /'=2\+2/);
}

async function testEnvExampleAndNoWorkerFile() {
  const envExample = fs.readFileSync(path.join(rootDir, ".env.example"), "utf8");
  const requiredKeys = [
    "NODE_ENV",
    "PORT",
    "MONGODB_URI",
    "FRONTEND_ORIGIN",
    "JWT_PRIVATE_KEY",
    "JWT_PUBLIC_KEY",
    "ACCESS_TOKEN_EXPIRES_IN",
    "REFRESH_TOKEN_DAYS",
    "COOKIE_SECURE",
    "COOKIE_SAMESITE",
    "MFA_ENCRYPTION_KEY",
    "MFA_ISSUER",
    "MFA_TEMP_TOKEN_EXPIRES_IN",
    "MFA_ENFORCE_REQUIRED_ROLES",
    "SECURITY_ENFORCE_CSP",
    "MAX_UPLOAD_BYTES",
    "RATE_LIMIT_ENABLED",
    "REDIS_URL"
  ];

  requiredKeys.forEach((key) => assert.match(envExample, new RegExp(`^${key}=`, "m")));
  assert.equal(/sk_live_|SG\.[A-Za-z0-9._-]+|BEGIN RSA PRIVATE KEY/.test(envExample), false);

  const workerModelPath = path.join(rootDir, "server", "models", "Worker.js");
  const workerRoutePath = path.join(rootDir, "server", "routes", "workerRoutes.js");
  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function testProductionSameSiteNoneRequiresSecure() {
  assert.throws(
    () => loadAppWithEnv({
      NODE_ENV: "production",
      FRONTEND_ORIGIN: "https://app.example.com",
      COOKIE_SECURE: "false",
      COOKIE_SAMESITE: "None"
    }),
    /COOKIE_SECURE must be true when COOKIE_SAMESITE=None in production/i
  );
}

async function main() {
  await runTest("security headers are present", testSecurityHeadersPresent);
  await runTest("HSTS is enabled only in production", testHstsProductionOnly);
  await runTest("CORS behavior is safe in prod and dev", testCorsPolicies);
  await runTest("JSON body limit and unknown route handling are safe", testJsonBodyLimitAndUnknownRoutes);
  await runTest("production error response does not leak stack trace", testProductionErrorDoesNotLeakStack);

  await runTest("rate limits, cookie security, and RS256 verification stay enforced", testRateLimitsAndCookieSecurityAndJwt);

  await runTest("upload rate limit works and document responses hide storage keys", testUploadRateLimitAndDocumentExposure);
  await runTest("audit redaction and CSV injection protection still work", testAuditAndCsvProtection);
  await runTest(".env.example is complete and no Worker file exists", testEnvExampleAndNoWorkerFile);
  await runTest("production SameSite=None requires secure cookie configuration", testProductionSameSiteNoneRequiresSecure);

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
