const { Vendor, MonthlySubmission, Document, Deficiency } = require("../models");
const createHttpError = require("../utils/httpError");

const MANUAL_CRITICALITY_POINTS = Object.freeze({
  None: 0,
  Low: 5,
  Medium: 10,
  High: 20,
  Critical: 30
});

const DEFICIENCY_SEVERITY_POINTS = Object.freeze({
  Low: 5,
  Medium: 10,
  High: 20,
  Critical: 35
});

function deriveRiskLevel(score) {
  if (score >= 75) {
    return "Critical";
  }

  if (score >= 50) {
    return "High";
  }

  if (score >= 25) {
    return "Medium";
  }

  return "Low";
}

function buildOrgQuery(orgId, filter = {}) {
  return {
    ...filter,
    orgId
  };
}

function normalizeDate(value) {
  if (!value) {
    return null;
  }

  return value instanceof Date ? value : new Date(value);
}

async function computeVendorRisk(vendorId, orgId) {
  const vendor = await Vendor.findOne(buildOrgQuery(orgId, { _id: vendorId })).lean();
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  const [submissions, documents, deficiencies] = await Promise.all([
    MonthlySubmission.find(buildOrgQuery(orgId, { vendorId })).lean(),
    Document.find(
      buildOrgQuery(orgId, {
        vendorId,
        isDeleted: false,
        isCurrentVersion: true
      })
    ).lean(),
    Deficiency.find(buildOrgQuery(orgId, { vendorId })).lean()
  ]);

  const breakdown = {
    vendorId: vendor._id,
    orgId: vendor.orgId,
    manualCriticality: {
      value: vendor.manualCriticality || "None",
      points: MANUAL_CRITICALITY_POINTS[vendor.manualCriticality] || 0
    },
    overduePendingItems: [],
    rejectedItems: [],
    documentExpiry: [],
    openDeficiencies: [],
    totals: {
      rawScore: 0,
      cappedScore: 0,
      riskLevel: "Low"
    }
  };

  let rawScore = breakdown.manualCriticality.points;
  const now = new Date();

  for (const submission of submissions) {
    const dueDate = normalizeDate(submission.dueDate);
    const isPastDue = Boolean(dueDate && dueDate.getTime() < now.getTime());

    for (const item of submission.items || []) {
      if (item.status === "Pending" && isPastDue) {
        breakdown.overduePendingItems.push({
          month: submission.month,
          itemKey: item.itemKey,
          dueDate: submission.dueDate,
          points: 10
        });
        rawScore += 10;
      }

      if (item.status === "Rejected" || item.reviewStatus === "Rejected") {
        breakdown.rejectedItems.push({
          month: submission.month,
          itemKey: item.itemKey,
          points: 15
        });
        rawScore += 15;
      }
    }
  }

  for (const document of documents) {
    if (!["Licence", "Contract"].includes(document.documentType) || !document.expiryDate) {
      continue;
    }

    const expiryDate = normalizeDate(document.expiryDate);
    if (!expiryDate) {
      continue;
    }

    if (expiryDate.getTime() < now.getTime()) {
      breakdown.documentExpiry.push({
        documentId: document._id,
        documentType: document.documentType,
        documentSubType: document.documentSubType,
        expiryDate: document.expiryDate,
        status: "Expired",
        points: 25
      });
      rawScore += 25;
      continue;
    }

    const daysUntilExpiry = Math.ceil((expiryDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
    if (daysUntilExpiry <= 30) {
      breakdown.documentExpiry.push({
        documentId: document._id,
        documentType: document.documentType,
        documentSubType: document.documentSubType,
        expiryDate: document.expiryDate,
        status: "ExpiringSoon",
        points: 10
      });
      rawScore += 10;
    }
  }

  for (const deficiency of deficiencies) {
    if (["Closed", "Accepted"].includes(deficiency.status)) {
      continue;
    }

    const points = DEFICIENCY_SEVERITY_POINTS[deficiency.severity] || 0;
    breakdown.openDeficiencies.push({
      deficiencyId: deficiency._id,
      deficiencyType: deficiency.deficiencyType,
      severity: deficiency.severity,
      status: deficiency.status,
      points
    });
    rawScore += points;
  }

  breakdown.totals.rawScore = rawScore;
  breakdown.totals.cappedScore = Math.min(rawScore, 100);
  breakdown.totals.riskLevel = deriveRiskLevel(breakdown.totals.cappedScore);

  return breakdown;
}

async function recomputeAndStoreVendorRisk(vendorId, orgId) {
  const [vendor, breakdown] = await Promise.all([
    Vendor.findOne(buildOrgQuery(orgId, { _id: vendorId })),
    computeVendorRisk(vendorId, orgId)
  ]);

  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  vendor.riskScore = breakdown.totals.cappedScore;
  vendor.riskLevel = breakdown.totals.riskLevel;
  await vendor.save();

  return {
    vendor,
    breakdown
  };
}

async function getRiskBreakdown(vendorId, orgId) {
  return computeVendorRisk(vendorId, orgId);
}

module.exports = {
  MANUAL_CRITICALITY_POINTS,
  DEFICIENCY_SEVERITY_POINTS,
  deriveRiskLevel,
  computeVendorRisk,
  recomputeAndStoreVendorRisk,
  getRiskBreakdown
};
