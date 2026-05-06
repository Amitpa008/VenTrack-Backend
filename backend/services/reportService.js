const { Vendor, MonthlySubmission, Document, Deficiency, User } = require("../models");
const createHttpError = require("../utils/httpError");

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_EXPORT_ROWS = 1000;
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

function normalizeDate(value) {
  if (!value) {
    return null;
  }

  return value instanceof Date ? value : new Date(value);
}

function monthInRange(month, monthFrom, monthTo) {
  if (!month) {
    return false;
  }

  if (monthFrom && month < monthFrom) {
    return false;
  }

  if (monthTo && month > monthTo) {
    return false;
  }

  return true;
}

function buildUserSummaryMap(users) {
  const map = new Map();
  users.forEach((user) => {
    map.set(user._id.toString(), {
      _id: user._id,
      name: user.name,
      email: user.email
    });
  });
  return map;
}

function paginateRows(rows, page = DEFAULT_PAGE, limit = DEFAULT_LIMIT) {
  const total = rows.length;
  const totalPages = Math.ceil(total / limit) || 1;
  const start = (page - 1) * limit;
  const data = rows.slice(start, start + limit);

  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages
    }
  };
}

function assertMonthRange(monthFrom, monthTo) {
  if (monthFrom && monthTo && monthFrom > monthTo) {
    throw createHttpError(400, "monthFrom must be less than or equal to monthTo");
  }
}

function assertDateRange(from, to) {
  if (from && to && from > to) {
    throw createHttpError(400, "from must be less than or equal to to");
  }
}

async function getOrgData(orgId) {
  const [vendors, submissions, documents, deficiencies, users] = await Promise.all([
    Vendor.find({ orgId }).lean(),
    MonthlySubmission.find({ orgId }).lean(),
    Document.find({ orgId }).lean(),
    Deficiency.find({ orgId }).lean(),
    User.find({ orgId, isActive: true }).lean()
  ]);

  return {
    vendors,
    submissions,
    documents,
    deficiencies,
    users
  };
}

function activeOpenDeficiencyStatuses() {
  return new Set(["Open", "Assigned", "Response Submitted", "Rejected", "Escalated"]);
}

async function getDashboardSummary(orgId) {
  const { vendors, submissions, documents, deficiencies } = await getOrgData(orgId);
  const now = new Date();
  const openStatuses = activeOpenDeficiencyStatuses();

  const activeVendors = vendors.filter((vendor) => vendor.status === "Active");
  const pendingSubmissionsCount = submissions.filter((submission) =>
    ["Pending", "In Progress", "Submitted"].includes(submission.overallStatus)
  ).length;
  const overdueSubmissionsCount = submissions.filter((submission) => {
    const dueDate = normalizeDate(submission.dueDate);
    return Boolean(
      dueDate &&
        dueDate.getTime() < now.getTime() &&
        !["Approved"].includes(submission.overallStatus)
    );
  }).length;
  const openDeficienciesCount = deficiencies.filter((entry) => openStatuses.has(entry.status)).length;
  const criticalDeficienciesCount = deficiencies.filter(
    (entry) => openStatuses.has(entry.status) && entry.severity === "Critical"
  ).length;
  const expiringDocumentsCount = documents.filter((document) => {
    const expiryDate = normalizeDate(document.expiryDate);
    return Boolean(
      document.isCurrentVersion &&
        document.isDeleted === false &&
        expiryDate &&
        expiryDate.getTime() >= now.getTime() &&
        expiryDate.getTime() <= now.getTime() + 30 * 24 * 60 * 60 * 1000
    );
  }).length;
  const highRiskVendorsCount = activeVendors.filter((vendor) => vendor.riskLevel === "High").length;
  const criticalRiskVendorsCount = activeVendors.filter((vendor) => vendor.riskLevel === "Critical").length;

  return {
    activeVendorsCount: activeVendors.length,
    pendingSubmissionsCount,
    overdueSubmissionsCount,
    openDeficienciesCount,
    criticalDeficienciesCount,
    expiringDocumentsCount,
    highRiskVendorsCount,
    criticalRiskVendorsCount
  };
}

async function getDashboardRisk(orgId) {
  const { vendors, documents, deficiencies, users } = await getOrgData(orgId);
  const now = new Date();
  const userMap = buildUserSummaryMap(users);
  const openStatuses = activeOpenDeficiencyStatuses();

  return vendors
    .filter((vendor) => vendor.status === "Active")
    .map((vendor) => {
      const activeOpenDeficiencyCount = deficiencies.filter(
        (entry) => entry.vendorId.toString() === vendor._id.toString() && openStatuses.has(entry.status)
      ).length;
      const expiringDocumentCount = documents.filter((document) => {
        const expiryDate = normalizeDate(document.expiryDate);
        return Boolean(
          document.vendorId.toString() === vendor._id.toString() &&
            document.isDeleted === false &&
            document.isCurrentVersion &&
            expiryDate &&
            expiryDate.getTime() >= now.getTime() &&
            expiryDate.getTime() <= now.getTime() + 30 * 24 * 60 * 60 * 1000
        );
      }).length;

      return {
        vendorId: vendor._id,
        vendorName: vendor.vendorName,
        vendorType: vendor.vendorType,
        riskScore: vendor.riskScore,
        riskLevel: vendor.riskLevel,
        manualCriticality: vendor.manualCriticality,
        complianceOwner: vendor.complianceOwner ? userMap.get(vendor.complianceOwner.toString()) || null : null,
        departmentOwner: vendor.departmentOwner ? userMap.get(vendor.departmentOwner.toString()) || null : null,
        activeOpenDeficiencyCount,
        expiringDocumentCount
      };
    })
    .sort((left, right) => {
      if (right.riskScore === left.riskScore) {
        return left.vendorName.localeCompare(right.vendorName);
      }

      return right.riskScore - left.riskScore;
    })
    .slice(0, 10);
}

async function getVendorComplianceRows(orgId, filters) {
  assertMonthRange(filters.monthFrom, filters.monthTo);

  const { vendors, submissions, deficiencies } = await getOrgData(orgId);
  const vendorMap = new Map(vendors.map((vendor) => [vendor._id.toString(), vendor]));

  return submissions
    .filter((submission) => {
      const vendor = vendorMap.get(submission.vendorId.toString());
      if (!vendor) {
        return false;
      }

      if (filters.vendorId && submission.vendorId.toString() !== filters.vendorId) {
        return false;
      }

      if (filters.status && submission.overallStatus !== filters.status) {
        return false;
      }

      if (filters.siteId && !((vendor.siteIds || []).map(String).includes(filters.siteId))) {
        return false;
      }

      return monthInRange(submission.month, filters.monthFrom, filters.monthTo);
    })
    .map((submission) => {
      const vendor = vendorMap.get(submission.vendorId.toString());
      const itemCounts = (submission.items || []).reduce(
        (accumulator, item) => {
          accumulator[item.status] = (accumulator[item.status] || 0) + 1;
          return accumulator;
        },
        {
          Pending: 0,
          Submitted: 0,
          Approved: 0,
          Rejected: 0,
          NA: 0
        }
      );

      const openDeficiencyCount = deficiencies.filter(
        (entry) =>
          entry.vendorId.toString() === vendor._id.toString() &&
          entry.month === submission.month &&
          ["Open", "Assigned", "Response Submitted", "Rejected", "Escalated"].includes(entry.status)
      ).length;

      return {
        vendorId: vendor._id,
        vendorName: vendor.vendorName,
        vendorType: vendor.vendorType,
        month: submission.month,
        overallStatus: submission.overallStatus,
        dueDate: submission.dueDate,
        submittedAt: submission.submittedAt,
        reviewedAt: submission.reviewedAt,
        pendingItemCount: itemCounts.Pending,
        submittedItemCount: itemCounts.Submitted,
        approvedItemCount: itemCounts.Approved,
        rejectedItemCount: itemCounts.Rejected,
        naItemCount: itemCounts.NA,
        declarationStatus: submission.declaration?.status || "Pending",
        openDeficiencyCount
      };
    })
    .sort((left, right) => {
      if (left.month === right.month) {
        return left.vendorName.localeCompare(right.vendorName);
      }

      return left.month < right.month ? -1 : 1;
    });
}

async function getDeficiencySummary(orgId, filters) {
  assertMonthRange(filters.monthFrom, filters.monthTo);

  const { deficiencies, vendors } = await getOrgData(orgId);
  const vendorMap = new Map(vendors.map((vendor) => [vendor._id.toString(), vendor]));
  const filtered = deficiencies.filter((entry) => {
    if (filters.vendorId && entry.vendorId.toString() !== filters.vendorId) {
      return false;
    }

    if (filters.severity && entry.severity !== filters.severity) {
      return false;
    }

    if (filters.status && entry.status !== filters.status) {
      return false;
    }

    if (filters.monthFrom || filters.monthTo) {
      return monthInRange(entry.month, filters.monthFrom, filters.monthTo);
    }

    return true;
  });

  const grouped = {
    bySeverity: {},
    byStatus: {},
    byDeficiencyType: {}
  };

  filtered.forEach((entry) => {
    grouped.bySeverity[entry.severity] = (grouped.bySeverity[entry.severity] || 0) + 1;
    grouped.byStatus[entry.status] = (grouped.byStatus[entry.status] || 0) + 1;
    grouped.byDeficiencyType[entry.deficiencyType] = (grouped.byDeficiencyType[entry.deficiencyType] || 0) + 1;
  });

  const detailRows = filtered.map((entry) => ({
    deficiencyId: entry._id,
    vendorName: vendorMap.get(entry.vendorId.toString())?.vendorName || null,
    month: entry.month || null,
    severity: entry.severity,
    status: entry.status,
    deficiencyType: entry.deficiencyType,
    complianceItem: entry.complianceItem,
    description: entry.description
  }));

  return {
    grouped,
    rows: detailRows
  };
}

async function getExpiryCalendarRows(orgId, filters) {
  assertDateRange(filters.from, filters.to);

  const { documents, vendors } = await getOrgData(orgId);
  const vendorMap = new Map(vendors.map((vendor) => [vendor._id.toString(), vendor]));
  const now = new Date();
  const fromDate = filters.from ? new Date(`${filters.from}T00:00:00.000Z`) : now;
  const toDate = filters.to ? new Date(`${filters.to}T23:59:59.999Z`) : new Date(now.getTime() + NINETY_DAYS_MS);

  return documents
    .filter((document) => {
      const expiryDate = normalizeDate(document.expiryDate);
      if (!document.isCurrentVersion || document.isDeleted || !expiryDate) {
        return false;
      }

      if (filters.vendorId && document.vendorId.toString() !== filters.vendorId) {
        return false;
      }

      if (filters.documentType && document.documentType !== filters.documentType) {
        return false;
      }

      if (filters.documentSubType && document.documentSubType !== filters.documentSubType) {
        return false;
      }

      return expiryDate.getTime() >= fromDate.getTime() && expiryDate.getTime() <= toDate.getTime();
    })
    .map((document) => {
      const expiryDate = normalizeDate(document.expiryDate);
      return {
        vendorName: vendorMap.get(document.vendorId.toString())?.vendorName || null,
        documentType: document.documentType,
        documentSubType: document.documentSubType,
        expiryDate: document.expiryDate,
        daysUntilExpiry: Math.ceil((expiryDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)),
        reviewStatus: document.reviewStatus
      };
    })
    .sort((left, right) => new Date(left.expiryDate).getTime() - new Date(right.expiryDate).getTime());
}

async function getNaApprovalRows(orgId, filters) {
  assertMonthRange(filters.monthFrom, filters.monthTo);

  const { submissions, vendors, users } = await getOrgData(orgId);
  const vendorMap = new Map(vendors.map((vendor) => [vendor._id.toString(), vendor]));
  const userMap = buildUserSummaryMap(users);
  const rows = [];

  submissions.forEach((submission) => {
    if (filters.vendorId && submission.vendorId.toString() !== filters.vendorId) {
      return;
    }

    if (!monthInRange(submission.month, filters.monthFrom, filters.monthTo)) {
      return;
    }

    (submission.items || []).forEach((item) => {
      const hasNaLifecycle =
        item.status === "NA" ||
        Boolean(item.naReason || item.naMarkedBy || item.naMarkedAt || item.naReviewedBy || item.naReviewedAt) ||
        ["Approved", "Rejected"].includes(item.naApprovalStatus || "");

      if (!hasNaLifecycle) {
        return;
      }

      if (filters.naApprovalStatus && item.naApprovalStatus !== filters.naApprovalStatus) {
        return;
      }

      rows.push({
        vendorName: vendorMap.get(submission.vendorId.toString())?.vendorName || null,
        month: submission.month,
        itemKey: item.itemKey,
        itemLabel: item.itemLabel,
        naReason: item.naReason || null,
        naApprovalStatus: item.naApprovalStatus || null,
        naMarkedBy: item.naMarkedBy ? userMap.get(item.naMarkedBy.toString()) || { _id: item.naMarkedBy } : null,
        naMarkedAt: item.naMarkedAt || null,
        naReviewedBy: item.naReviewedBy ? userMap.get(item.naReviewedBy.toString()) || { _id: item.naReviewedBy } : null,
        naReviewedAt: item.naReviewedAt || null
      });
    });
  });

  return rows.sort((left, right) => {
    if (left.month === right.month) {
      return left.vendorName.localeCompare(right.vendorName);
    }

    return left.month < right.month ? -1 : 1;
  });
}

module.exports = {
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_EXPORT_ROWS,
  paginateRows,
  getDashboardSummary,
  getDashboardRisk,
  getVendorComplianceRows,
  getDeficiencySummary,
  getExpiryCalendarRows,
  getNaApprovalRows
};
