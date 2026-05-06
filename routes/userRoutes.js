const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/permissions");
const {
  listUsers,
  createUser,
  getUserById,
  updateUser,
  updateUserStatus
} = require("../controllers/userController");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("user:manage"), listUsers);
router.post("/", requirePermission("user:manage"), createUser);
router.get("/:id", requirePermission("user:manage"), getUserById);
router.patch("/:id", requirePermission("user:manage"), updateUser);
router.patch("/:id/status", requirePermission("user:manage"), updateUserStatus);

module.exports = router;
