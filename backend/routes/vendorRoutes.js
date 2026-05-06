const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission, requireVendorScope } = require("../middleware/permissions");
const {
  listVendors,
  createVendor,
  getVendorById,
  updateVendor,
  updateVendorStatus,
  getVendorRisk,
  generateVendorEvidencePack
} = require("../controllers/vendorController");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("vendor:read"), listVendors);
router.post("/", requirePermission("vendor:write"), createVendor);
router.get("/:id/evidence-pack", requirePermission("submission:review"), generateVendorEvidencePack);
router.get("/:id", requirePermission("vendor:read"), requireVendorScope(), getVendorById);
router.patch("/:id", requirePermission("vendor:write"), updateVendor);
router.patch("/:id/status", requirePermission("vendor:write"), updateVendorStatus);
router.get("/:id/risk", requirePermission("vendor:read"), requireVendorScope(), getVendorRisk);

module.exports = router;
