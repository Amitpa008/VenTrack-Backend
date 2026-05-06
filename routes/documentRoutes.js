const express = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission, requireVendorScope } = require("../middleware/permissions");
const { singleFileUpload } = require("../middleware/upload");
const { createRateLimitMiddleware } = require("../services/rateLimitService");
const {
  getExpiringDocuments,
  getDocumentById,
  listDocuments,
  uploadDocument,
  getDocumentUrl,
  getDocumentVersions,
  updateDocumentMetadata,
  softDeleteDocument
} = require("../controllers/documentController");

const router = express.Router();

router.use(authenticate);

router.get("/expiring", requirePermission("document:read"), getExpiringDocuments);
router.get("/", requirePermission("document:read"), listDocuments);
router.post("/upload", createRateLimitMiddleware("documents_upload"), requirePermission("document:upload"), singleFileUpload("file"), uploadDocument);
router.get("/:id/url", requirePermission("document:read"), requireVendorScope(), getDocumentUrl);
router.get("/:id/versions", requirePermission("document:read"), requireVendorScope(), getDocumentVersions);
router.get("/:id", requirePermission("document:read"), requireVendorScope(), getDocumentById);
router.patch("/:id", requirePermission("document:review"), updateDocumentMetadata);
router.delete("/:id", requirePermission("document:delete"), softDeleteDocument);

module.exports = router;
