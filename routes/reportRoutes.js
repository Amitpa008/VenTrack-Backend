const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/permissions");
const {
  getVendorComplianceReport,
  exportVendorComplianceReport,
  getDeficiencySummaryReport,
  exportDeficiencySummaryReport,
  getExpiryCalendarReport,
  exportExpiryCalendarReport,
  getNaApprovalsReport,
  exportNaApprovalsReport
} = require("../controllers/reportController");

const router = express.Router();

router.use(authenticate);

router.get("/vendor-compliance", requirePermission("report:read"), getVendorComplianceReport);
router.get("/vendor-compliance/export", requirePermission("report:read"), exportVendorComplianceReport);
router.get("/deficiency-summary", requirePermission("report:read"), getDeficiencySummaryReport);
router.get("/deficiency-summary/export", requirePermission("report:read"), exportDeficiencySummaryReport);
router.get("/expiry-calendar", requirePermission("report:read"), getExpiryCalendarReport);
router.get("/expiry-calendar/export", requirePermission("report:read"), exportExpiryCalendarReport);
router.get("/na-approvals", requirePermission("report:read"), getNaApprovalsReport);
router.get("/na-approvals/export", requirePermission("report:read"), exportNaApprovalsReport);

module.exports = router;
