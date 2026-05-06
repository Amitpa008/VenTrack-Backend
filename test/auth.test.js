const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const { privateKey } = require("./testEnv");

const app = require("../app");
const { User, RefreshSession, Organisation } = require("../models");
const { verifyAccessToken } = require("../services/authService");

const originalMethods = {
  userFindOne: User.findOne,
  userFindById: User.findById,
  userSave: User.prototype.save,
  refreshFindById: RefreshSession.findById,
  refreshFind: RefreshSession.find,
  refreshFindOne: RefreshSession.findOne,
  refreshUpdateMany: RefreshSession.updateMany,
  refreshSave: RefreshSession.prototype.save
};

const state = {
  users: [],
  sessions: []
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
    const email = filter?.email;
    const user = state.users.find((entry) => entry.email === email) || null;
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
}

function resetState() {
  state.users.length = 0;
  state.sessions.length = 0;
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
    ...overrides
  });

  await user.save();
  return user;
}

function extractRefreshCookie(response) {
  const cookies = response.headers["set-cookie"] || [];
  const refreshCookie = cookies.find((cookie) => cookie.startsWith("refreshToken="));
  return refreshCookie ? refreshCookie.split(";")[0] : null;
}

async function loginAndExtractSession() {
  const response = await request(app).post("/api/v1/auth/login").send({
    email: "auth@example.com",
    password: "Password123!"
  });

  return {
    response,
    accessToken: response.body.data.accessToken,
    refreshCookie: extractRefreshCookie(response),
    session: state.sessions[state.sessions.length - 1]
  };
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

async function testLoginSuccess() {
  await createUser();

  const response = await request(app).post("/api/v1/auth/login").send({
    email: "auth@example.com",
    password: "Password123!"
  });

  assert.equal(response.status, 200);
  assert.ok(response.body.data.accessToken);
  assert.ok(extractRefreshCookie(response));
  const setCookieHeader = response.headers["set-cookie"]?.find((entry) => entry.startsWith("refreshToken="));
  assert.match(setCookieHeader, /HttpOnly/i);
  assert.match(setCookieHeader, /SameSite=Lax/i);
  assert.match(setCookieHeader, /Path=\/api\/v1\/auth/i);
}

async function testLoginFailureGenericMessage() {
  await createUser();

  const response = await request(app).post("/api/v1/auth/login").send({
    email: "auth@example.com",
    password: "wrong-password"
  });

  assert.equal(response.status, 401);
  assert.equal(response.body.message, "Invalid email or password");
}

async function testAccountLockAfterFiveFailedAttempts() {
  const user = await createUser();

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await request(app).post("/api/v1/auth/login").send({
      email: "auth@example.com",
      password: "wrong-password"
    });

    assert.equal(response.status, 401);
  }

  assert.equal(user.failedLoginCount, 5);
  assert.ok(user.lockedUntil instanceof Date);
}

async function testLoginCreatesRefreshSession() {
  await createUser();

  await request(app).post("/api/v1/auth/login").send({
    email: "auth@example.com",
    password: "Password123!"
  });

  assert.equal(state.sessions.length, 1);
  assert.ok(state.sessions[0].tokenHash);
}

async function testAccessTokenVerificationUsesRs256Only() {
  await createUser();
  const { accessToken } = await loginAndExtractSession();

  const payload = verifyAccessToken(accessToken);
  assert.equal(payload.role, "admin");

  const hsToken = jwt.sign(
    {
      userId: "123",
      orgId: "456",
      role: "admin"
    },
    "hs-secret",
    {
      algorithm: "HS256",
      expiresIn: "15m"
    }
  );

  const response = await request(app)
    .get("/api/v1/auth/sessions")
    .set("Authorization", `Bearer ${hsToken}`);

  assert.equal(response.status, 401);
}

async function testRefreshRotatesRefreshToken() {
  await createUser();
  const { refreshCookie, session: firstSession } = await loginAndExtractSession();

  const response = await request(app)
    .post("/api/v1/auth/refresh")
    .set("Cookie", refreshCookie)
    .send({});

  assert.equal(response.status, 200);
  const rotatedCookie = extractRefreshCookie(response);
  assert.ok(rotatedCookie);
  assert.notEqual(rotatedCookie, refreshCookie);
  assert.ok(firstSession.revokedAt instanceof Date);
  assert.equal(state.sessions.length, 2);
}

async function testOldRefreshReuseRevokesAllSessions() {
  await createUser();
  const { refreshCookie } = await loginAndExtractSession();

  const refreshResponse = await request(app)
    .post("/api/v1/auth/refresh")
    .set("Cookie", refreshCookie)
    .send({});

  assert.equal(refreshResponse.status, 200);

  const reuseResponse = await request(app)
    .post("/api/v1/auth/refresh")
    .set("Cookie", refreshCookie)
    .send({});

  assert.equal(reuseResponse.status, 401);
  const activeSessions = state.sessions.filter((entry) => entry.revokedAt === null);
  assert.equal(activeSessions.length, 0);
}

async function testLogoutRevokesCurrentSession() {
  await createUser();
  const { accessToken, refreshCookie, session } = await loginAndExtractSession();

  const response = await request(app)
    .post("/api/v1/auth/logout")
    .set("Authorization", `Bearer ${accessToken}`)
    .set("Cookie", refreshCookie)
    .send({});

  assert.equal(response.status, 200);
  assert.ok(session.revokedAt instanceof Date);
}

async function testLogoutAllRevokesAllSessions() {
  await createUser();
  await loginAndExtractSession();
  const secondLogin = await loginAndExtractSession();

  const response = await request(app)
    .post("/api/v1/auth/logout-all")
    .set("Authorization", `Bearer ${secondLogin.accessToken}`)
    .set("Cookie", secondLogin.refreshCookie)
    .send({});

  assert.equal(response.status, 200);
  assert.equal(state.sessions.every((entry) => entry.revokedAt instanceof Date), true);
}

async function testSessionsListExcludesTokenHash() {
  await createUser();
  const login = await loginAndExtractSession();

  const response = await request(app)
    .get("/api/v1/auth/sessions")
    .set("Authorization", `Bearer ${login.accessToken}`)
    .set("Cookie", login.refreshCookie);

  assert.equal(response.status, 200);
  assert.equal(response.body.data.sessions.length, 1);
  assert.equal(response.body.data.sessions[0].tokenHash, undefined);
}

async function testChangePasswordRequiresCurrentPassword() {
  await createUser();
  const login = await loginAndExtractSession();

  const response = await request(app)
    .post("/api/v1/auth/change-password")
    .set("Authorization", `Bearer ${login.accessToken}`)
    .set("Cookie", login.refreshCookie)
    .send({
      currentPassword: "wrong-password",
      newPassword: "NewPassword123!"
    });

  assert.equal(response.status, 400);
}

async function testUserModelStillHasNoRefreshTokenField() {
  assert.equal(User.schema.path("refreshToken"), undefined);
}

async function main() {
  installModelMocks();

  await runTest("Login succeeds with valid credentials", testLoginSuccess);
  await runTest("Login fails with invalid password without revealing email existence", testLoginFailureGenericMessage);
  await runTest("Account locks after 5 failed attempts", testAccountLockAfterFiveFailedAttempts);
  await runTest("Successful login creates RefreshSession", testLoginCreatesRefreshSession);
  await runTest("Access token verifies with RS256 only", testAccessTokenVerificationUsesRs256Only);
  await runTest("/auth/refresh rotates refresh token", testRefreshRotatesRefreshToken);
  await runTest("Old refresh token reuse revokes all active sessions", testOldRefreshReuseRevokesAllSessions);
  await runTest("/auth/logout revokes current session", testLogoutRevokesCurrentSession);
  await runTest("/auth/logout-all revokes all sessions for user", testLogoutAllRevokesAllSessions);
  await runTest("/auth/sessions lists active sessions without tokenHash", testSessionsListExcludesTokenHash);
  await runTest("/auth/change-password requires current password", testChangePasswordRequiresCurrentPassword);
  await runTest("User model still has no refreshToken field", testUserModelStillHasNoRefreshTokenField);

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
