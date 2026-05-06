const { createAuditLog } = require("../services/auditService");
const { getDashboardSummary, getDashboardRisk } = require("../services/reportService");
const asyncHandler = require("../utils/asyncHandler");

const getSummary = asyncHandler(async (req, res) => {
  const summary = await getDashboardSummary(req.user.orgId);

  await createAuditLog({
    req,
    action: "DASHBOARD_SUMMARY_VIEWED",
    entityType: "User",
    entityId: req.user._id,
    before: null,
    after: { orgId: req.user.orgId }
  });

  res.status(200).json({
    success: true,
    data: summary,
    message: "Dashboard summary fetched successfully"
  });
});

const getRisk = asyncHandler(async (req, res) => {
  const rows = await getDashboardRisk(req.user.orgId);

  await createAuditLog({
    req,
    action: "DASHBOARD_RISK_VIEWED",
    entityType: "User",
    entityId: req.user._id,
    before: null,
    after: { orgId: req.user.orgId, rowCount: rows.length }
  });

  res.status(200).json({
    success: true,
    data: rows,
    message: "Dashboard risk fetched successfully"
  });
});

module.exports = {
  getSummary,
  getRisk
};
