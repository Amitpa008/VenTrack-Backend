const express = require("express");
const {
  login,
  refresh,
  logout,
  logoutAll,
  listSessions,
  revokeSpecificSession,
  changePassword,
  forgotPassword,
  resetPassword,
  acceptInvite,
  startMfaSetup,
  verifyMfaSetup,
  verifyMfaLogin,
  disableMfa
} = require("../controllers/authController");
const { authenticate } = require("../middleware/auth");
const { createRateLimitMiddleware } = require("../services/rateLimitService");

const router = express.Router();

router.post("/login", createRateLimitMiddleware("auth_login"), login);
router.post("/forgot-password", createRateLimitMiddleware("auth_forgot_password"), forgotPassword);
router.post("/reset-password", createRateLimitMiddleware("auth_reset_password"), resetPassword);
router.post("/invite/accept", acceptInvite);
router.post("/mfa/setup", authenticate, startMfaSetup);
router.post("/mfa/verify-setup", authenticate, verifyMfaSetup);
router.post("/mfa/verify", createRateLimitMiddleware("auth_mfa_verify"), verifyMfaLogin);
router.post("/mfa/disable", authenticate, disableMfa);
router.post("/refresh", refresh);
router.post("/logout", authenticate, logout);
router.post("/logout-all", authenticate, logoutAll);
router.get("/sessions", authenticate, listSessions);
router.delete("/sessions/:sessionId", authenticate, revokeSpecificSession);
router.post("/change-password", authenticate, changePassword);

module.exports = router;
