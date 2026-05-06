const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/permissions");
const { resolveVendorFiling } = require("../controllers/vendorFilingController");

const router = express.Router();

router.use(authenticate);

router.post("/resolve", requirePermission("submission:read"), resolveVendorFiling);

module.exports = router;
