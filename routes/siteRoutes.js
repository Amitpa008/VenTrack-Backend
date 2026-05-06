const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/permissions");
const {
  listSites,
  createSite,
  getSiteById,
  updateSite,
  updateSiteStatus
} = require("../controllers/siteController");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("site:read"), listSites);
router.post("/", requirePermission("site:write"), createSite);
router.get("/:id", requirePermission("site:read"), getSiteById);
router.patch("/:id", requirePermission("site:write"), updateSite);
router.patch("/:id/status", requirePermission("site:write"), updateSiteStatus);

module.exports = router;
