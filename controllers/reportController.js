const { createAuditLog } = require("../services/auditService");
const {
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_EXPORT_ROWS,
  paginateRows,
  getVendorComplianceRows,
  getDeficiencySummary,
  getExpiryCalendarRows,
  getNaApprovalRows
} = require("../services/reportService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const { buildCsv } = require("../utils/csv");
const { Joi, rejectArrayOrObjectQueryParams, validatePayload } = require("../utils/validators");

function parsePagination(query, allowedKeys) {
  rejectArrayOrObjectQueryParams(query, allowedKeys);

  const page = query.page ? Number(query.page) : DEFAULT_PAGE;
  const limit = query.limit ? Number(query.limit) : DEFAULT_LIMIT;

  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw createHttpError(400, "page and limit must be valid positive integers");
  }

  return { page, limit };
}

function sendCsv(res, fileName, columns, rows) {
  const safeRows = rows.slice(0, MAX_EXPORT_ROWS);
  const csv = buildCsv(columns, safeRows);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.status(200).send(csv);
}

const vendorComplianceFilterSchema = Joi.object({
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  monthFrom: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
  monthTo: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
  status: Joi.string().valid("Pending", "In Progress", "Submitted", "Approved", "Rejected", "Overdue"),
  siteId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  page: Joi.any(),
  limit: Joi.any()
}).unknown(false);

const deficiencySummaryFilterSchema = Joi.object({
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  severity: Joi.string().valid("Low", "Medium", "High", "Critical"),
  status: Joi.string().valid("Open", "Assigned", "Response Submitted", "Accepted", "Rejected", "Closed", "Escalated"),
  monthFrom: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
  monthTo: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
  detail: Joi.string().valid("true", "false"),
  page: Joi.any(),
  limit: Joi.any()
}).unknown(false);

const expiryCalendarFilterSchema = Joi.object({
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  documentType: Joi.string().valid("ComplianceProof", "Licence", "Contract", "Declaration", "Other"),
  documentSubType: Joi.string().trim().max(100),
  from: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/),
  to: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/),
  page: Joi.any(),
  limit: Joi.any()
}).unknown(false);

const naApprovalFilterSchema = Joi.object({
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  monthFrom: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
  monthTo: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/),
  naApprovalStatus: Joi.string().valid("Pending", "Approved", "Rejected"),
  page: Joi.any(),
  limit: Joi.any()
}).unknown(false);

async function auditReport(req, action, after) {
  await createAuditLog({
    req,
    action,
    entityType: "User",
    entityId: req.user._id,
    before: null,
    after
  });
}

const getVendorComplianceReport = asyncHandler(async (req, res) => {
  const { page, limit } = parsePagination(req.query, ["vendorId", "monthFrom", "monthTo", "status", "siteId", "page", "limit"]);
  const filters = validatePayload(vendorComplianceFilterSchema, req.query);
  const rows = await getVendorComplianceRows(req.user.orgId, filters);
  const result = paginateRows(rows, page, limit);

  await auditReport(req, "REPORT_VENDOR_COMPLIANCE_VIEWED", { filters, rowCount: rows.length });

  res.status(200).json({
    success: true,
    data: result.data,
    pagination: result.pagination,
    message: "Vendor compliance report fetched successfully"
  });
});

const exportVendorComplianceReport = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["vendorId", "monthFrom", "monthTo", "status", "siteId"]);
  const filters = validatePayload(vendorComplianceFilterSchema.fork(["page", "limit"], (schema) => schema.forbidden()), req.query);
  const rows = await getVendorComplianceRows(req.user.orgId, filters);

  await auditReport(req, "REPORT_VENDOR_COMPLIANCE_EXPORTED", { filters, rowCount: rows.length });

  sendCsv(
    res,
    "vendor-compliance.csv",
    [
      { key: "vendorName", header: "Vendor Name" },
      { key: "vendorType", header: "Vendor Type" },
      { key: "month", header: "Month" },
      { key: "overallStatus", header: "Overall Status" },
      { key: "dueDate", header: "Due Date" },
      { key: "submittedAt", header: "Submitted At" },
      { key: "reviewedAt", header: "Reviewed At" },
      { key: "pendingItemCount", header: "Pending Item Count" },
      { key: "submittedItemCount", header: "Submitted Item Count" },
      { key: "approvedItemCount", header: "Approved Item Count" },
      { key: "rejectedItemCount", header: "Rejected Item Count" },
      { key: "naItemCount", header: "NA Item Count" },
      { key: "declarationStatus", header: "Declaration Status" },
      { key: "openDeficiencyCount", header: "Open Deficiency Count" }
    ],
    rows
  );
});

const getDeficiencySummaryReport = asyncHandler(async (req, res) => {
  const { page, limit } = parsePagination(req.query, ["vendorId", "severity", "status", "monthFrom", "monthTo", "detail", "page", "limit"]);
  const filters = validatePayload(deficiencySummaryFilterSchema, req.query);
  const result = await getDeficiencySummary(req.user.orgId, filters);
  const detail = filters.detail === "true";
  const rows = detail ? result.rows : [];
  const paginated = paginateRows(rows, page, limit);

  await auditReport(req, "REPORT_DEFICIENCY_SUMMARY_VIEWED", { filters, rowCount: result.rows.length, detail });

  res.status(200).json({
    success: true,
    data: detail ? paginated.data : [],
    grouped: result.grouped,
    pagination: detail ? paginated.pagination : undefined,
    message: "Deficiency summary report fetched successfully"
  });
});

const exportDeficiencySummaryReport = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["vendorId", "severity", "status", "monthFrom", "monthTo", "detail"]);
  const filters = validatePayload(deficiencySummaryFilterSchema.fork(["page", "limit"], (schema) => schema.forbidden()), req.query);
  const result = await getDeficiencySummary(req.user.orgId, filters);
  const rows = filters.detail === "true"
    ? result.rows
    : [
        ...Object.entries(result.grouped.bySeverity).map(([groupValue, count]) => ({
          groupCategory: "severity",
          groupValue,
          count
        })),
        ...Object.entries(result.grouped.byStatus).map(([groupValue, count]) => ({
          groupCategory: "status",
          groupValue,
          count
        })),
        ...Object.entries(result.grouped.byDeficiencyType).map(([groupValue, count]) => ({
          groupCategory: "deficiencyType",
          groupValue,
          count
        }))
      ];

  await auditReport(req, "REPORT_DEFICIENCY_SUMMARY_EXPORTED", { filters, rowCount: rows.length });

  const columns = filters.detail === "true"
    ? [
        { key: "vendorName", header: "Vendor Name" },
        { key: "month", header: "Month" },
        { key: "severity", header: "Severity" },
        { key: "status", header: "Status" },
        { key: "deficiencyType", header: "Deficiency Type" },
        { key: "complianceItem", header: "Compliance Item" },
        { key: "description", header: "Description" }
      ]
    : [
        { key: "groupCategory", header: "Group Category" },
        { key: "groupValue", header: "Group Value" },
        { key: "count", header: "Count" }
      ];

  sendCsv(res, "deficiency-summary.csv", columns, rows);
});

const getExpiryCalendarReport = asyncHandler(async (req, res) => {
  const { page, limit } = parsePagination(req.query, ["vendorId", "documentType", "documentSubType", "from", "to", "page", "limit"]);
  const filters = validatePayload(expiryCalendarFilterSchema, req.query);
  const rows = await getExpiryCalendarRows(req.user.orgId, filters);
  const result = paginateRows(rows, page, limit);

  await auditReport(req, "REPORT_EXPIRY_CALENDAR_VIEWED", { filters, rowCount: rows.length });

  res.status(200).json({
    success: true,
    data: result.data,
    pagination: result.pagination,
    message: "Expiry calendar report fetched successfully"
  });
});

const exportExpiryCalendarReport = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["vendorId", "documentType", "documentSubType", "from", "to"]);
  const filters = validatePayload(expiryCalendarFilterSchema.fork(["page", "limit"], (schema) => schema.forbidden()), req.query);
  const rows = await getExpiryCalendarRows(req.user.orgId, filters);

  await auditReport(req, "REPORT_EXPIRY_CALENDAR_EXPORTED", { filters, rowCount: rows.length });

  sendCsv(
    res,
    "expiry-calendar.csv",
    [
      { key: "vendorName", header: "Vendor Name" },
      { key: "documentType", header: "Document Type" },
      { key: "documentSubType", header: "Document Sub Type" },
      { key: "expiryDate", header: "Expiry Date" },
      { key: "daysUntilExpiry", header: "Days Until Expiry" },
      { key: "reviewStatus", header: "Review Status" }
    ],
    rows
  );
});

const getNaApprovalsReport = asyncHandler(async (req, res) => {
  const { page, limit } = parsePagination(req.query, ["vendorId", "monthFrom", "monthTo", "naApprovalStatus", "page", "limit"]);
  const filters = validatePayload(naApprovalFilterSchema, req.query);
  const rows = await getNaApprovalRows(req.user.orgId, filters);
  const normalizedRows = rows.map((row) => ({
    ...row,
    naMarkedBy: row.naMarkedBy ? { _id: row.naMarkedBy._id, name: row.naMarkedBy.name || null, email: row.naMarkedBy.email || null } : null,
    naReviewedBy: row.naReviewedBy ? { _id: row.naReviewedBy._id, name: row.naReviewedBy.name || null, email: row.naReviewedBy.email || null } : null
  }));
  const result = paginateRows(normalizedRows, page, limit);

  await auditReport(req, "REPORT_NA_APPROVALS_VIEWED", { filters, rowCount: rows.length });

  res.status(200).json({
    success: true,
    data: result.data,
    pagination: result.pagination,
    message: "NA approvals report fetched successfully"
  });
});

const exportNaApprovalsReport = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["vendorId", "monthFrom", "monthTo", "naApprovalStatus"]);
  const filters = validatePayload(naApprovalFilterSchema.fork(["page", "limit"], (schema) => schema.forbidden()), req.query);
  const rows = await getNaApprovalRows(req.user.orgId, filters);
  const exportRows = rows.map((row) => ({
    vendorName: row.vendorName,
    month: row.month,
    itemKey: row.itemKey,
    itemLabel: row.itemLabel,
    naReason: row.naReason,
    naApprovalStatus: row.naApprovalStatus,
    naMarkedByName: row.naMarkedBy?.name || null,
    naMarkedByEmail: row.naMarkedBy?.email || null,
    naMarkedAt: row.naMarkedAt,
    naReviewedByName: row.naReviewedBy?.name || null,
    naReviewedByEmail: row.naReviewedBy?.email || null,
    naReviewedAt: row.naReviewedAt
  }));

  await auditReport(req, "REPORT_NA_APPROVALS_EXPORTED", { filters, rowCount: rows.length });

  sendCsv(
    res,
    "na-approvals.csv",
    [
      { key: "vendorName", header: "Vendor Name" },
      { key: "month", header: "Month" },
      { key: "itemKey", header: "Item Key" },
      { key: "itemLabel", header: "Item Label" },
      { key: "naReason", header: "NA Reason" },
      { key: "naApprovalStatus", header: "NA Approval Status" },
      { key: "naMarkedByName", header: "NA Marked By Name" },
      { key: "naMarkedByEmail", header: "NA Marked By Email" },
      { key: "naMarkedAt", header: "NA Marked At" },
      { key: "naReviewedByName", header: "NA Reviewed By Name" },
      { key: "naReviewedByEmail", header: "NA Reviewed By Email" },
      { key: "naReviewedAt", header: "NA Reviewed At" }
    ],
    exportRows
  );
});

module.exports = {
  getVendorComplianceReport,
  exportVendorComplianceReport,
  getDeficiencySummaryReport,
  exportDeficiencySummaryReport,
  getExpiryCalendarReport,
  exportExpiryCalendarReport,
  getNaApprovalsReport,
  exportNaApprovalsReport
};
