const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const fs = require("node:fs");
const jwt = require("jsonwebtoken");
const path = require("node:path");
const request = require("supertest");

require("./testEnv");
const app = require("../app");
const env = require("../config/env");
const { User, RefreshSession, AuditLog, Organisation } = require("../models");
const { verifyAccessToken } = require("../services/authService");
const {
  decryptSecret,
  generateTotpCode,
  signMfaTempToken
} = require("../services/mfaService");

const originalMethods = {
  userFindOne: User.findOne,
  userFindById: User.findById,
  userSave: User.prototype.save,
  refreshFindById: RefreshSession.findById,
  refreshFind: RefreshSession.find,
  refreshFindOne: RefreshSession.findOne,
  refreshUpdateMany: RefreshSession.updateMany,
  refreshSave: RefreshSession.prototype.save,
  auditCreate: AuditLog.create
};

const originalMfaEnforce = env.MFA_ENFORCE_REQUIRED_ROLES;

const state = {
  users: [],
  sessions: [],
  auditLogs: []
};

function queryResult(value) {
  return {
    select: async () => value,
    sort: async () => value,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject)
  };
}

function installModelMocks() {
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
    let user = null;
    if (filter?.email) {
      user = state.users.find((entry) => entry.email === filter.email) || null;
    } else if (filter?._id) {
      user = state.users.find((entry) => entry._id.toString() === filter._id.toString()) || null;
    }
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

  RefreshSession.findOne = (filter) => {
    const session = state.sessions.find((entry) => {
      return Object.entries(filter).every(([key, value]) => {
        if (value && typeof value === "object" && "$gt" in value) {
          return entry[key] > value.$gt;
        }

        return entry[key]?.toString?.() === value?.toString?.() || entry[key] === value;
      });
    }) || null;

    return queryResult(session);
  };

  RefreshSession.find = (filter) => {
    const sessions = state.sessions.filter((entry) => {
      return Object.entries(filter).every(([key, value]) => {
        if (value && typeof value === "object" && "$gt" in value) {
          return entry[key] > value.$gt;
        }

        return entry[key]?.toString?.() === value?.toString?.() || entry[key] === value;
      });
    });

    return {
      sort: async () => [...sessions].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    };
  };

  RefreshSession.updateMany = async (filter, update) => {
    let modifiedCount = 0;

    state.sessions.forEach((entry) => {
      const matches = Object.entries(filter).every(([key, value]) => {
        return entry[key]?.toString?.() === value?.toString?.() || entry[key] === value;
      });

      if (matches) {
        Object.assign(entry, update.$set || {});
        modifiedCount += 1;
      }
    });

    return { modifiedCount };
  };

  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };
}

function restoreModelMocks() {
  User.findOne = originalMethods.userFindOne;
  User.findById = originalMethods.userFindById;
  User.prototype.save = originalMethods.userSave;
  RefreshSession.findById = originalMethods.refreshFindById;
  RefreshSession.find = originalMethods.refreshFind;
  RefreshSession.findOne = originalMethods.refreshFindOne;
  RefreshSession.updateMany = originalMethods.refreshUpdateMany;
  RefreshSession.prototype.save = originalMethods.refreshSave;
  AuditLog.create = originalMethods.auditCreate;
  env.MFA_ENFORCE_REQUIRED_ROLES = originalMfaEnforce;
}

function resetState() {
  state.users.length = 0;
  state.sessions.length = 0;
  state.auditLogs.length = 0;
  env.MFA_ENFORCE_REQUIRED_ROLES = originalMfaEnforce;
}

async function createUser(overrides = {}) {
  const org = new Organisation({ name: "Acme Ltd" });
  const passwordHash = await bcrypt.hash(overrides.password || "Password123!", 12);
  const user = new User({
    name: "MFA User",
    email: "mfa@example.com",
    passwordHash,
    role: "admin",
    orgId: org._id,
    failedLoginCount: 0,
    lockedUntil: null,
    isActive: true,
    mfaEnabled: false,
    mfaSecret: null,
    ...overrides
  });

  await user.save();
  return user;
}

function createAccessToken(user) {
  return jwt.sign(
    {
      userId: user._id.toString(),
      orgId: user.orgId.toString(),
      role: user.role,
      vendorId: user.vendorId ? user.vendorId.toString() : null
    },
    process.env.JWT_PRIVATE_KEY,
    {
      algorithm: "RS256",
      expiresIn: "15m"
    }
  );
}

function authHeader(user) {
  return `Bearer ${createAccessToken(user)}`;
}

function extractRefreshCookie(response) {
  const cookies = response.headers["set-cookie"] || [];
  const refreshCookie = cookies.find((cookie) => cookie.startsWith("refreshToken="));
  return refreshCookie ? refreshCookie.split(";")[0] : null;
}

function currentTotpForUser(user) {
  const secret = decryptSecret(user.mfaSecret);
  return generateTotpCode(secret);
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

async function testMfaSetupRequiresAuthAndReturnsSecret() {
  const unauthResponse = await request(app).post("/api/v1/auth/mfa/setup").send({});
  assert.equal(unauthResponse.status, 401);

  const user = await createUser();
  const response = await request(app)
    .post("/api/v1/auth/mfa/setup")
    .set("Authorization", authHeader(user))
    .send({});

  assert.equal(response.status, 200);
  assert.ok(response.body.data.otpauthUrl);
  assert.ok(response.body.data.manualSecret);
  assert.ok(user.mfaSecret);
  assert.notEqual(user.mfaSecret, response.body.data.manualSecret);
  assert.equal(user.toJSON().mfaSecret, undefined);
}

async function testVerifySetupEnableAndRejectInvalid() {
  const user = await createUser();
  const setupResponse = await request(app)
    .post("/api/v1/auth/mfa/setup")
    .set("Authorization", authHeader(user))
    .send({});

  const badResponse = await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: "000000" });

  const goodResponse = await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: generateTotpCode(setupResponse.body.data.manualSecret) });

  assert.equal(badResponse.status, 400);
  assert.equal(goodResponse.status, 200);
  assert.equal(user.mfaEnabled, true);
}

async function testLoginWithMfaEnabledReturnsTempTokenWithoutSessionOrCookie() {
  const user = await createUser();
  await request(app).post("/api/v1/auth/mfa/setup").set("Authorization", authHeader(user)).send({});
  await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: currentTotpForUser(user) });

  const response = await request(app).post("/api/v1/auth/login").send({
    email: "mfa@example.com",
    password: "Password123!"
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.mfaRequired, true);
  assert.ok(response.body.data.tempToken);
  assert.equal(response.body.data.accessToken, undefined);
  assert.equal(state.sessions.length, 0);
  assert.equal(extractRefreshCookie(response), null);
}

async function testMfaVerifyRejectsNormalTokenAndExpiredTempToken() {
  const user = await createUser();
  await request(app).post("/api/v1/auth/mfa/setup").set("Authorization", authHeader(user)).send({});
  await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: currentTotpForUser(user) });

  const normalAccessResponse = await request(app).post("/api/v1/auth/mfa/verify").send({
    tempToken: createAccessToken(user),
    code: currentTotpForUser(user)
  });

  const expiredTempToken = signMfaTempToken(user);
  const expiredPayload = jwt.decode(expiredTempToken);
  const forcedExpiredToken = jwt.sign(
    {
      userId: expiredPayload.userId,
      purpose: "mfa_login"
    },
    process.env.JWT_PRIVATE_KEY,
    {
      algorithm: "RS256",
      expiresIn: -10
    }
  );

  const expiredResponse = await request(app).post("/api/v1/auth/mfa/verify").send({
    tempToken: forcedExpiredToken,
    code: currentTotpForUser(user)
  });

  assert.equal(normalAccessResponse.status, 401);
  assert.equal(expiredResponse.status, 401);
}

async function testMfaVerifySuccessCreatesSessionAndCookie() {
  const user = await createUser();
  await request(app).post("/api/v1/auth/mfa/setup").set("Authorization", authHeader(user)).send({});
  await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: currentTotpForUser(user) });

  const loginResponse = await request(app).post("/api/v1/auth/login").send({
    email: "mfa@example.com",
    password: "Password123!"
  });

  const verifyResponse = await request(app).post("/api/v1/auth/mfa/verify").send({
    tempToken: loginResponse.body.data.tempToken,
    code: currentTotpForUser(user)
  });

  assert.equal(verifyResponse.status, 200);
  assert.ok(verifyResponse.body.data.accessToken);
  assert.ok(verifyAccessToken(verifyResponse.body.data.accessToken));
  assert.equal(state.sessions.length, 1);
  assert.ok(extractRefreshCookie(verifyResponse));
}

async function testMfaDisableRequiresPasswordAndCodeAndClearsSecret() {
  const user = await createUser();
  await request(app).post("/api/v1/auth/mfa/setup").set("Authorization", authHeader(user)).send({});
  await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: currentTotpForUser(user) });

  const wrongPassword = await request(app)
    .post("/api/v1/auth/mfa/disable")
    .set("Authorization", authHeader(user))
    .send({
      currentPassword: "wrong",
      code: currentTotpForUser(user)
    });

  const wrongCode = await request(app)
    .post("/api/v1/auth/mfa/disable")
    .set("Authorization", authHeader(user))
    .send({
      currentPassword: "Password123!",
      code: "000000"
    });

  const goodResponse = await request(app)
    .post("/api/v1/auth/mfa/disable")
    .set("Authorization", authHeader(user))
    .send({
      currentPassword: "Password123!",
      code: currentTotpForUser(user)
    });

  assert.equal(wrongPassword.status, 400);
  assert.equal(wrongCode.status, 400);
  assert.equal(goodResponse.status, 200);
  assert.equal(user.mfaEnabled, false);
  assert.equal(user.mfaSecret, null);
}

async function testRequiredRolesSetupRequiredAndEnforcement() {
  const admin = await createUser({ role: "admin", email: "adminmfa@example.com" });
  const officer = await createUser({ role: "compliance_officer", email: "officermfa@example.com" });
  const superAdmin = await createUser({ role: "super_admin", email: "supermfa@example.com" });

  const adminResponse = await request(app).post("/api/v1/auth/login").send({
    email: "adminmfa@example.com",
    password: "Password123!"
  });
  const officerResponse = await request(app).post("/api/v1/auth/login").send({
    email: "officermfa@example.com",
    password: "Password123!"
  });
  const superResponse = await request(app).post("/api/v1/auth/login").send({
    email: "supermfa@example.com",
    password: "Password123!"
  });

  assert.equal(adminResponse.status, 200);
  assert.ok(adminResponse.body.data.accessToken);
  assert.equal(adminResponse.body.data.mfaSetupRequired, undefined);
  assert.equal(adminResponse.body.data.mfaSetupRecommended, true);
  assert.ok(extractRefreshCookie(adminResponse));
  assert.equal(officerResponse.body.data.mfaSetupRequired, undefined);
  assert.equal(officerResponse.body.data.mfaSetupRecommended, true);
  assert.ok(officerResponse.body.data.accessToken);
  assert.equal(superResponse.body.data.mfaSetupRequired, undefined);
  assert.equal(superResponse.body.data.mfaSetupRecommended, true);
  assert.ok(superResponse.body.data.accessToken);

  env.MFA_ENFORCE_REQUIRED_ROLES = true;
  const blockedResponse = await request(app).post("/api/v1/auth/login").send({
    email: "adminmfa@example.com",
    password: "Password123!"
  });

  assert.equal(blockedResponse.status, 200);
  assert.equal(blockedResponse.body.data.mfaSetupRequired, true);
  assert.equal(blockedResponse.body.data.accessToken, undefined);
  assert.equal(extractRefreshCookie(blockedResponse), null);
  assert.equal(state.sessions.length, 3);

  env.MFA_ENFORCE_REQUIRED_ROLES = false;
}

async function testUnknownAndArrayFieldsAndAudits() {
  const user = await createUser();
  const setupResponse = await request(app)
    .post("/api/v1/auth/mfa/setup")
    .set("Authorization", authHeader(user))
    .send({ extra: true });

  assert.equal(setupResponse.status, 400);

  const actualSetup = await request(app)
    .post("/api/v1/auth/mfa/setup")
    .set("Authorization", authHeader(user))
    .send({});
  const goodCode = generateTotpCode(actualSetup.body.data.manualSecret);

  const arrayResponse = await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: ["123456"] });

  const verifySetup = await request(app)
    .post("/api/v1/auth/mfa/verify-setup")
    .set("Authorization", authHeader(user))
    .send({ code: goodCode });

  const loginResponse = await request(app).post("/api/v1/auth/login").send({
    email: "mfa@example.com",
    password: "Password123!"
  });

  const verifyResponse = await request(app).post("/api/v1/auth/mfa/verify").send({
    tempToken: loginResponse.body.data.tempToken,
    code: currentTotpForUser(user)
  });

  await request(app)
    .post("/api/v1/auth/mfa/disable")
    .set("Authorization", `Bearer ${verifyResponse.body.data.accessToken}`)
    .send({
      currentPassword: "Password123!",
      code: currentTotpForUser(user)
    });

  assert.equal(arrayResponse.status, 400);
  assert.equal(verifySetup.status, 200);
  assert.ok(state.auditLogs.some((entry) => entry.action === "MFA_SETUP_STARTED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "MFA_SETUP_VERIFIED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "MFA_LOGIN_VERIFIED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "MFA_DISABLED"));
  assert.equal(fs.existsSync(path.join(process.cwd(), "server", "models", "Worker.js")), false);
}

async function main() {
  installModelMocks();

  await runTest("mfa setup requires authenticated user and returns otpauth URL and manual secret", testMfaSetupRequiresAuthAndReturnsSecret);
  await runTest("encrypted mfaSecret is stored and verify-setup enables MFA with valid TOTP", testVerifySetupEnableAndRejectInvalid);
  await runTest("login with mfaEnabled=true returns mfaRequired and no session or cookie", testLoginWithMfaEnabledReturnsTempTokenWithoutSessionOrCookie);
  await runTest("/auth/mfa/verify rejects normal access token and expired temp token", testMfaVerifyRejectsNormalTokenAndExpiredTempToken);
  await runTest("/auth/mfa/verify succeeds with valid temp token and creates refresh session", testMfaVerifySuccessCreatesSessionAndCookie);
  await runTest("/auth/mfa/disable requires current password and valid TOTP and clears secret", testMfaDisableRequiresPasswordAndCodeAndClearsSecret);
  await runTest("required MFA roles get mfaSetupRequired and enforcement blocks login sessions", testRequiredRolesSetupRequiredAndEnforcement);
  await runTest("unknown fields and array/object fields are rejected and audit logs are created", testUnknownAndArrayFieldsAndAudits);

  restoreModelMocks();

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

main().catch((error) => {
  restoreModelMocks();
  console.error(error);
  process.exit(1);
});
