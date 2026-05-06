const express = require("express");
const { authenticate } = require("../middleware/auth");
const {
  requirePermission,
  requireVendorScope,
  requireDifferentNaApprover
} = require("../middleware/permissions");
const {
  getPendingSubmissions,
  generateSubmissions,
  listSubmissions,
  createSubmission,
  getSubmissionById,
  getSubmissionItemDetail,
  updateSubmissionItem,
  markSubmissionItemNa,
  updateSubmissionItemCompletion,
  addSubmissionItemComment,
  reviewSubmissionItemNa,
  reviewSubmission,
  submitDeclaration,
  uploadSubmissionProof
} = require("../controllers/submissionController");
const { singleFileUpload } = require("../middleware/upload");

const router = express.Router();

router.use(authenticate);

router.get("/pending", requirePermission("submission:review"), getPendingSubmissions);
router.post("/generate", requirePermission("submission:create"), generateSubmissions);
router.get("/", requirePermission("submission:read"), listSubmissions);
router.post("/", requirePermission("submission:create"), createSubmission);
router.get("/:id", requirePermission("submission:read"), requireVendorScope(), getSubmissionById);
router.get("/:id/items/:itemKey/detail", requirePermission("submission:read"), requireVendorScope(), getSubmissionItemDetail);
router.post(
  "/:id/items/:itemKey/upload",
  requirePermission("submission:uploadProof"),
  requireVendorScope(),
  singleFileUpload("file"),
  uploadSubmissionProof
);
router.patch("/:id/items/:itemKey/completion", requirePermission("submission:read"), requireVendorScope(), updateSubmissionItemCompletion);
router.post("/:id/items/:itemKey/comments", requirePermission("submission:read"), requireVendorScope(), addSubmissionItemComment);
router.patch("/:id/items/:itemKey", requirePermission("submission:review"), updateSubmissionItem);
router.post("/:id/items/:itemKey/na", requirePermission("submission:markNA"), markSubmissionItemNa);
router.patch(
  "/:id/items/:itemKey/na-review",
  requirePermission("submission:approveNA"),
  requireDifferentNaApprover(),
  reviewSubmissionItemNa
);
router.patch("/:id/review", requirePermission("submission:review"), reviewSubmission);
router.post("/:id/declaration", requirePermission("submission:declare"), requireVendorScope(), submitDeclaration);

module.exports = router;
