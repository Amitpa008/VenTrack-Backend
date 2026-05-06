const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/permissions");
const { getAuditLogs, exportAuditLogs } = require("../controllers/auditLogController");

const router = express.Router();

router.use(authenticate);
router.use(requirePermission("auditlog:read"));

router.get("/", getAuditLogs);
router.get("/export", exportAuditLogs);

module.exports = router;
