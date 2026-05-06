const { Deficiency, Document, MonthlySubmission } = require("../models");
const createHttpError = require("../utils/httpError");

const OPEN_AUTO_DEFICIENCY_STATUSES = ["Open", "Assigned", "Response Submitted", "Rejected", "Escalated"];

async function createAutoDeficiency({
  orgId,
  vendorId,
  month = null,
  deficiencyType,
  complianceItem,
  description,
  severity
}) {
  const existing = await Deficiency.findOne({
    orgId,
    vendorId,
    month: month || null,
    deficiencyType,
    complianceItem,
    status: { $in: OPEN_AUTO_DEFICIENCY_STATUSES }
  });

  if (existing) {
    return existing;
  }

  const deficiency = new Deficiency({
    orgId,
    vendorId,
    month: month || null,
    deficiencyType,
    complianceItem,
    description,
    severity,
    autoCreated: true,
    timeline: [
      {
        actorId: null,
        actorRole: "system",
        action: "Created",
        comment: description,
        newStatus: "Open",
        createdAt: new Date()
      }
    ]
  });

  await deficiency.save();
  return deficiency;
}

async function createMissingProofDeficiency(submissionId, itemKey) {
  const submission = await MonthlySubmission.findById(submissionId);
  if (!submission) {
    throw createHttpError(404, "Submission not found");
  }

  return createAutoDeficiency({
    orgId: submission.orgId,
    vendorId: submission.vendorId,
    month: submission.month,
    deficiencyType: "MissingProof",
    complianceItem: itemKey,
    description: `Missing proof for ${itemKey} for ${submission.month}`,
    severity: "High"
  });
}

async function createRejectedProofDeficiency(submissionId, itemKey) {
  const submission = await MonthlySubmission.findById(submissionId);
  if (!submission) {
    throw createHttpError(404, "Submission not found");
  }

  return createAutoDeficiency({
    orgId: submission.orgId,
    vendorId: submission.vendorId,
    month: submission.month,
    deficiencyType: "Other",
    complianceItem: itemKey,
    description: `Rejected proof for ${itemKey} for ${submission.month}`,
    severity: "High"
  });
}

async function createExpiredDocumentDeficiency(documentId) {
  const document = await Document.findById(documentId);
  if (!document) {
    throw createHttpError(404, "Document not found");
  }

  return createAutoDeficiency({
    orgId: document.orgId,
    vendorId: document.vendorId,
    month: document.month || null,
    deficiencyType: document.documentType === "Contract" ? "ExpiredContract" : "ExpiredLicence",
    complianceItem: document.documentType === "Contract" ? "Contract" : "LabourLicence",
    description: `${document.documentType} expired${document.fileName ? `: ${document.fileName}` : ""}`,
    severity: "Critical"
  });
}

async function createNANotApprovedDeficiency(submissionId, itemKey) {
  const submission = await MonthlySubmission.findById(submissionId);
  if (!submission) {
    throw createHttpError(404, "Submission not found");
  }

  return createAutoDeficiency({
    orgId: submission.orgId,
    vendorId: submission.vendorId,
    month: submission.month,
    deficiencyType: "NANotApproved",
    complianceItem: itemKey,
    description: `NA request not approved for ${itemKey} for ${submission.month}`,
    severity: "Medium"
  });
}

module.exports = {
  createAutoDeficiency,
  createMissingProofDeficiency,
  createRejectedProofDeficiency,
  createExpiredDocumentDeficiency,
  createNANotApprovedDeficiency
};
