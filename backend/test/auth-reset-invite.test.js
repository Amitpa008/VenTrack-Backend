const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const request = require("supertest");

require("./testEnv");
const app = require("../app");
const env = require("../config/env");
const { User, RefreshSession, AuditLog, Organisation } = require("../models");
const { hashSecret } = require("../services/authService");

const originalMethods = {
  userFindOne: User.findOne,
  userFind: User.find,
  userFindById: User.findById,
  userSave: User.prototype.save,
  refreshUpdateMany: RefreshSession.updateMany,
  auditCreate: AuditLog.create
};

const originalNodeEnv = env.NODE_ENV;

const state = {
  users: [],
  sessions: [],
  auditLogs: []
};

function queryResult(value) {
  return {
    select: async () => value,
    sort: async () => value,
    lean: async () => value,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject)
  };
}

function createArrayQuery(values) {
  return {
    select: async () => values,
    sort: async () => values,
    lean: async () => values,
    then: (resolve, reject) => Promise.resolve(values).then(resolve, reject),
    catch: (reject) => Promise.resolve(values).catch(reject)
  };
}

function matchesFilter(entry, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === "object" && "$ne" in value) {
      return entry[key] !== value.$ne;
    }

    if (value && typeof value === "object" && "$in" in value) {
      return value.$in.map(String).includes(entry[key]?.toString?.() || String(entry[key]));
    }

    return entry[key]?.toString?.() === value?.toString?.() || entry[key] === value;
  });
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

  User.findOne = (filter) => {
    let user = null;

    if (filter?.email) {
      user = state.users.find((entry) => entry.email === filter.email) || null;
    } else if (filter?._id) {
      user = state.users.find((entry) => entry._id.toString() === filter._id.toString()) || null;
    } else {
      user = state.users.find((entry) => matchesFilter(entry, filter)) || null;
    }

    return queryResult(user);
  };

  User.find = (filter) => {
    const users = state.users.filter((entry) => matchesFilter(entry, filter));
    return createArrayQuery(users);
  };

  User.findById = (id) => {
    const user = state.users.find((entry) => entry._id.toString() === id.toString()) || null;
    return queryResult(user);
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
  User.find = originalMethods.userFind;
  User.findById = originalMethods.userFindById;
  User.prototype.save = originalMethods.userSave;
  RefreshSession.updateMany = originalMethods.refreshUpdateMany;
  AuditLog.create = originalMethods.auditCreate;
  env.NODE_ENV = originalNodeEnv;
}

function resetState() {
  state.users.length = 0;
  state.sessions.length = 0;
  state.auditLogs.length = 0;
  env.NODE_ENV = originalNodeEnv;
}

async function createUser(overrides = {}) {
  const org = new Organisation({ name: "Acme Ltd" });
  const passwordHash = await bcrypt.hash(overrides.password || "Password123!", 12);
  const user = new User({
    name: "Auth User",
    email: "auth@example.com",
    passwordHash,
    role: "admin",
    orgId: org._id,
    failedLoginCount: 0,
    lockedUntil: null,
    isActive: true,
    passwordResetToken: null,
    passwordResetExpiry: null,
    ...overrides
  });

  await user.save();
  return user;
}

function createSession(user, overrides = {}) {
  const session = new RefreshSession({
    userId: user._id,
    orgId: user.orgId,
    tokenHash: overrides.tokenHash || "hashed-refresh",
    deviceId: "device",
    userAgent: "agent",
    ipAddress: "127.0.0.1",
    expiresAt: overrides.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000),
    revokedAt: overrides.revokedAt || null
  });

  state.sessions.push(session);
  return session;
}

async function issueStoredToken(user, expiresAt = new Date(Date.now() + 60 * 60 * 1000)) {
  const rawToken = `token-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  user.passwordResetToken = await hashSecret(rawToken);
  user.passwordResetExpiry = expiresAt;
  await user.save();
  return rawToken;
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

async function testForgotPasswordGenericResponses() {
  await createUser();

  const existingResponse = await request(app).post("/api/v1/auth/forgot-password").send({
    email: "auth@example.com"
  });

  const unknownResponse = await request(app).post("/api/v1/auth/forgot-password").send({
    email: "unknown@example.com"
  });

  assert.equal(existingResponse.status, 200);
  assert.equal(unknownResponse.status, 200);
  assert.equal(existingResponse.body.message, unknownResponse.body.message);
}

async function testForgotPasswordStoresOnlyHashedToken() {
  const user = await createUser();

  const response = await request(app).post("/api/v1/auth/forgot-password").send({
    email: "auth@example.com"
  });

  assert.equal(response.status, 200);
  assert.ok(response.body.data?.token);
  assert.ok(user.passwordResetToken);
  assert.notEqual(user.passwordResetToken, response.body.data.token);
  assert.ok(user.passwordResetExpiry instanceof Date);
}

async function testResetPasswordSuccessExpirySingleUseRevokeSessionsAndClearLockout() {
  const user = await createUser({
    failedLoginCount: 4,
    lockedUntil: new Date(Date.now() + 15 * 60 * 1000)
  });
  const token = await issueStoredToken(user);
  createSession(user);
  createSession(user);

  const response = await request(app).post("/api/v1/auth/reset-password").send({
    token,
    newPassword: "NewPassword123!"
  });

  const reuseResponse = await request(app).post("/api/v1/auth/reset-password").send({
    token,
    newPassword: "AnotherPassword123!"
  });

  assert.equal(response.status, 200);
  assert.equal(reuseResponse.status, 400);
  assert.equal(user.passwordResetToken, null);
  assert.equal(user.passwordResetExpiry, null);
  assert.equal(user.failedLoginCount, 0);
  assert.equal(user.lockedUntil, null);
  assert.equal(state.sessions.every((entry) => entry.revokedAt instanceof Date), true);
  assert.equal(await bcrypt.compare("NewPassword123!", user.passwordHash), true);
}

async function testResetPasswordExpiredAndWeakPasswordAndUnknownFields() {
  const user = await createUser();
  const expiredToken = await issueStoredToken(user, new Date(Date.now() - 60 * 1000));

  const expiredResponse = await request(app).post("/api/v1/auth/reset-password").send({
    token: expiredToken,
    newPassword: "NewPassword123!"
  });

  const weakPasswordResponse = await request(app).post("/api/v1/auth/reset-password").send({
    token: expiredToken,
    newPassword: "weakpass"
  });

  const unknownFieldResponse = await request(app).post("/api/v1/auth/reset-password").send({
    token: expiredToken,
    newPassword: "NewPassword123!",
    extraField: true
  });

  const arrayFieldResponse = await request(app)
    .post("/api/v1/auth/reset-password")
    .send({
      token: ["bad"],
      newPassword: "NewPassword123!"
    });

  assert.equal(expiredResponse.status, 400);
  assert.equal(weakPasswordResponse.status, 400);
  assert.equal(unknownFieldResponse.status, 400);
  assert.equal(arrayFieldResponse.status, 400);
}

async function testInviteAcceptSuccessExpirySingleUseAndActivation() {
  const user = await createUser({
    email: "invite@example.com",
    isActive: false
  });
  const token = await issueStoredToken(user);

  const response = await request(app).post("/api/v1/auth/invite/accept").send({
    token,
    newPassword: "InvitePass123!"
  });

  const reuseResponse = await request(app).post("/api/v1/auth/invite/accept").send({
    token,
    newPassword: "InvitePass123!"
  });

  const expiredUser = await createUser({
    email: "expiredinvite@example.com",
    isActive: false
  });
  const expiredToken = await issueStoredToken(expiredUser, new Date(Date.now() - 1000));

  const expiredResponse = await request(app).post("/api/v1/auth/invite/accept").send({
    token: expiredToken,
    newPassword: "InvitePass123!"
  });

  assert.equal(response.status, 200);
  assert.equal(reuseResponse.status, 400);
  assert.equal(expiredResponse.status, 400);
  assert.equal(user.isActive, true);
  assert.equal(user.passwordResetToken, null);
  assert.equal(await bcrypt.compare("InvitePass123!", user.passwordHash), true);
}

async function testProductionDoesNotReturnRawTokensAndAuditsCreated() {
  env.NODE_ENV = "production";
  const user = await createUser();

  const forgotResponse = await request(app).post("/api/v1/auth/forgot-password").send({
    email: "auth@example.com"
  });

  const resetToken = await issueStoredToken(user);
  const resetResponse = await request(app).post("/api/v1/auth/reset-password").send({
    token: resetToken,
    newPassword: "ProdReset123!"
  });

  const invitedUser = await createUser({
    email: "prodinvite@example.com",
    isActive: false
  });
  const inviteToken = await issueStoredToken(invitedUser);
  const inviteResponse = await request(app).post("/api/v1/auth/invite/accept").send({
    token: inviteToken,
    newPassword: "ProdInvite123!"
  });

  assert.equal(forgotResponse.status, 200);
  assert.equal(forgotResponse.body.data, null);
  assert.equal(resetResponse.status, 200);
  assert.equal(inviteResponse.status, 200);
  assert.ok(state.auditLogs.some((entry) => entry.action === "PASSWORD_RESET_REQUESTED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "PASSWORD_RESET_COMPLETED"));
  assert.ok(state.auditLogs.some((entry) => entry.action === "INVITE_ACCEPTED"));
}

async function testNoWorkerFileCreated() {
  const workerModelPath = path.join(process.cwd(), "server", "models", "Worker.js");
  const workerRoutePath = path.join(process.cwd(), "server", "routes", "workerRoutes.js");
  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function main() {
  installModelMocks();

  await runTest("forgot-password returns generic response for existing and unknown email", testForgotPasswordGenericResponses);
  await runTest("forgot-password stores only hashed token", testForgotPasswordStoresOnlyHashedToken);
  await runTest("reset-password succeeds, is single-use, revokes sessions, and clears lockout", testResetPasswordSuccessExpirySingleUseRevokeSessionsAndClearLockout);
  await runTest("reset-password fails for expired token, weak password, unknown fields, and array/object fields", testResetPasswordExpiredAndWeakPasswordAndUnknownFields);
  await runTest("invite accept succeeds, fails when expired, is single-use, and activates user", testInviteAcceptSuccessExpirySingleUseAndActivation);
  await runTest("raw tokens are not returned in production mode and audit logs are created", testProductionDoesNotReturnRawTokensAndAuditsCreated);
  await runTest("no Worker route/model/file exists", testNoWorkerFileCreated);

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
