const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission, requireVendorScope } = require("../middleware/permissions");
const {
  listDeficiencies,
  createDeficiency,
  getDeficiencyById,
  updateDeficiencyStatus,
  submitDeficiencyResponse,
  assignDeficiency
} = require("../controllers/deficiencyController");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("deficiency:read"), listDeficiencies);
router.post("/", requirePermission("deficiency:create"), createDeficiency);
router.get("/:id", requirePermission("deficiency:read"), requireVendorScope(), getDeficiencyById);
router.patch("/:id/status", requirePermission("deficiency:status"), updateDeficiencyStatus);
router.post("/:id/response", requirePermission("deficiency:respond"), requireVendorScope(), submitDeficiencyResponse);
router.patch("/:id/assign", requirePermission("deficiency:assign"), assignDeficiency);

module.exports = router;
