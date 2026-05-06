const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/permissions");
const { getSettings, updateSettings } = require("../controllers/settingsController");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("settings:read"), getSettings);
router.patch("/", requirePermission("settings:write"), updateSettings);

module.exports = router;
