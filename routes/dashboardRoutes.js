const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/permissions");
const { getSummary, getRisk } = require("../controllers/dashboardController");

const router = express.Router();

router.use(authenticate);
router.get("/summary", requirePermission("report:read"), getSummary);
router.get("/risk", requirePermission("report:read"), getRisk);

module.exports = router;
