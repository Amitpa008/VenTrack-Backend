const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const request = require("supertest");

require("./testEnv");

const { MonthlySubmission } = require("../models");
const {
  ROLE_PERMISSIONS,
  buildOrgScopedQuery,
  requirePermission,
  requireVendorScope,
  requireDifferentNaApprover
} = require("../middleware/permissions");
const { errorHandler, notFoundHandler } = require("../middleware/errorHandler");

const originalMonthlySubmissionFindOne = MonthlySubmission.findOne;

function createTestApp(user) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = user;
    next();
  });

  app.get("/write-check", requirePermission("vendor:write"), (req, res) => {
    res.status(200).json({ success: true });
  });

  app.get("/review-check", requirePermission("submission:review"), (req, res) => {
    res.status(200).json({ success: true });
  });

  app.get("/report-check", requirePermission("report:read"), (req, res) => {
    res.status(200).json({ success: true });
  });

  app.get("/vendors/:vendorId", requirePermission("vendor:read"), requireVendorScope(), (req, res) => {
    res.status(200).json({ success: true, vendorId: req.params.vendorId });
  });

  app.patch(
    "/submissions/:id/items/:itemKey/na-review",
    requireDifferentNaApprover(),
    (req, res) => {
      res.status(200).json({ success: true });
    }
  );

  app.get("/org-query", (req, res) => {
    const query = buildOrgScopedQuery(req, { status: "Active", orgId: req.body?.orgId || req.query.orgId || req.params.orgId });
    res.status(200).json({ success: true, data: query });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

function createUser(overrides = {}) {
  return {
    _id: "507f1f77bcf86cd799439011",
    orgId: "507f1f77bcf86cd799439021",
    role: "viewer",
    vendorId: "507f1f77bcf86cd799439031",
    ...overrides
  };
}

async function runTest(name, fn) {
  try {
    MonthlySubmission.findOne = originalMonthlySubmissionFindOne;
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

async function testAdminPassesWritePermission() {
  const app = createTestApp(createUser({ role: "admin" }));
  const response = await request(app).get("/write-check");
  assert.equal(response.status, 200);
}

async function testViewerFailsWritePermission() {
  const app = createTestApp(createUser({ role: "viewer" }));
  const response = await request(app).get("/write-check");
  assert.equal(response.status, 403);
}

async function testComplianceOfficerPassesSubmissionReviewPermission() {
  const app = createTestApp(createUser({ role: "compliance_officer" }));
  const response = await request(app).get("/review-check");
  assert.equal(response.status, 200);
}

async function testVendorContactPassesReadPermissionWhenScopeMatches() {
  const user = createUser({ role: "vendor_contact", vendorId: "vendor-1" });
  const app = createTestApp(user);
  const response = await request(app).get("/vendors/vendor-1");
  assert.equal(response.status, 200);
}

async function testVendorContactGets404WhenScopeDoesNotMatch() {
  const user = createUser({ role: "vendor_contact", vendorId: "vendor-1" });
  const app = createTestApp(user);
  const response = await request(app).get("/vendors/vendor-2");
  assert.equal(response.status, 404);
}

async function testVendorContactDoesNotInheritReportPermission() {
  const app = createTestApp(createUser({ role: "vendor_contact" }));
  const response = await request(app).get("/report-check");
  assert.equal(response.status, 403);
  assert.equal(ROLE_PERMISSIONS.vendor_contact.includes("report:read"), false);
}

async function testOrgIdComesOnlyFromAuthenticatedUser() {
  const app = createTestApp(createUser({ orgId: "org-from-jwt" }));
  const response = await request(app)
    .get("/org-query?orgId=org-from-query")
    .send({ orgId: "org-from-body" });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.orgId, "org-from-jwt");
}

async function testRequireDifferentNaApproverBlocksSameUser() {
  MonthlySubmission.findOne = async (filter) => {
    assert.equal(filter._id, "submission-1");
    assert.equal(filter.orgId, "org-1");

    return {
      items: [
        {
          itemKey: "EPF",
          naMarkedBy: {
            toString: () => "user-1"
          }
        }
      ]
    };
  };

  const app = createTestApp(createUser({ _id: "user-1", orgId: "org-1", role: "compliance_officer" }));
  const response = await request(app).patch("/submissions/submission-1/items/EPF/na-review");
  assert.equal(response.status, 403);
}

async function testRequireDifferentNaApproverAllowsDifferentUser() {
  MonthlySubmission.findOne = async () => {
    return {
      items: [
        {
          itemKey: "EPF",
          naMarkedBy: {
            toString: () => "user-1"
          }
        }
      ]
    };
  };

  const app = createTestApp(createUser({ _id: "user-2", orgId: "org-1", role: "compliance_officer" }));
  const response = await request(app).patch("/submissions/submission-1/items/EPF/na-review");
  assert.equal(response.status, 200);
}

async function testNoWorkerRouteModelOrFileCreated() {
  const workerFilePath = path.join(process.cwd(), "server", "models", "Worker.js");
  assert.equal(fs.existsSync(workerFilePath), false);
  assert.equal(require("../models").Worker, undefined);
}

async function main() {
  await runTest("admin passes write permission", testAdminPassesWritePermission);
  await runTest("viewer fails write permission", testViewerFailsWritePermission);
  await runTest("compliance_officer passes submission review permission", testComplianceOfficerPassesSubmissionReviewPermission);
  await runTest("vendor_contact can pass read permission only when vendor scope matches", testVendorContactPassesReadPermissionWhenScopeMatches);
  await runTest("vendor_contact gets 404 when vendor scope does not match", testVendorContactGets404WhenScopeDoesNotMatch);
  await runTest("vendor_contact does not inherit general viewer/report permissions", testVendorContactDoesNotInheritReportPermission);
  await runTest("orgId is taken only from req.user.orgId", testOrgIdComesOnlyFromAuthenticatedUser);
  await runTest("requireDifferentNaApprover blocks the same user who marked NA", testRequireDifferentNaApproverBlocksSameUser);
  await runTest("requireDifferentNaApprover allows a different compliance user", testRequireDifferentNaApproverAllowsDifferentUser);
  await runTest("no Worker route/model/file is created", testNoWorkerRouteModelOrFileCreated);

  MonthlySubmission.findOne = originalMonthlySubmissionFindOne;

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

main().catch((error) => {
  MonthlySubmission.findOne = originalMonthlySubmissionFindOne;
  console.error(error);
  process.exit(1);
});
