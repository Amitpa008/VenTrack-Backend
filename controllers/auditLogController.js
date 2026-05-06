const { AuditLog } = require("../models");
const { createAuditLog } = require("../services/auditService");
const {
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_EXPORT_ROWS,
  getAuditLogRows,
  paginateRows
} = require("../services/auditLogService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const { buildCsv } = require("../utils/csv");
const { Joi, rejectArrayOrObjectQueryParams, validatePayload } = require("../utils/validators");

const auditLogFilterSchema = Joi.object({
  entityType: Joi.string().valid(
    "Vendor",
    "Site",
    "MonthlySubmission",
    "Document",
    "Deficiency",
    "User",
    "Organisation",
    "OrgSettings",
    "RefreshSession",
    "NotificationLog",
    "AuditLog"
  ),
  entityId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  actorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  actorRole: Joi.string().valid("super_admin", "admin", "compliance_officer", "viewer", "vendor_contact"),
  action: Joi.string().trim().max(120),
  dateFrom: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/),
  dateTo: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/),
  search: Joi.string().trim().max(120),
  page: Joi.any(),
  limit: Joi.any()
}).unknown(false);

function parsePagination(query, allowedKeys) {
  rejectArrayOrObjectQueryParams(query, allowedKeys);

  const page = query.page ? Number(query.page) : DEFAULT_PAGE;
  const limit = query.limit ? Number(query.limit) : DEFAULT_LIMIT;

  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw createHttpError(400, "page and limit must be valid positive integers");
  }

  return { page, limit };
}

function validateDateRange(filters) {
  if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
    throw createHttpError(400, "dateFrom must be less than or equal to dateTo");
  }
}

function buildExportCsv(rows) {
  const exportRows = rows.slice(0, MAX_EXPORT_ROWS).map((row) => ({
    timestamp: row.timestamp ? new Date(row.timestamp).toISOString() : "",
    actorId: row.actorId ? String(row.actorId) : "",
    actorRole: row.actorRole || "",
    action: row.action || "",
    entityType: row.entityType || "",
    entityId: row.entityId ? String(row.entityId) : "",
    before: row.before === null || row.before === undefined ? "" : JSON.stringify(row.before),
    after: row.after === null || row.after === undefined ? "" : JSON.stringify(row.after),
    ipAddress: row.ipAddress || ""
  }));

  return buildCsv(
    [
      { key: "timestamp", header: "Timestamp" },
      { key: "actorId", header: "Actor ID" },
      { key: "actorRole", header: "Actor Role" },
      { key: "action", header: "Action" },
      { key: "entityType", header: "Entity Type" },
      { key: "entityId", header: "Entity ID" },
      { key: "before", header: "Before" },
      { key: "after", header: "After" },
      { key: "ipAddress", header: "IP Address" }
    ],
    exportRows
  );
}

const getAuditLogs = asyncHandler(async (req, res) => {
  const allowedKeys = ["entityType", "entityId", "actorId", "actorRole", "action", "dateFrom", "dateTo", "search", "page", "limit"];
  const { page, limit } = parsePagination(req.query, allowedKeys);
  const filters = validatePayload(auditLogFilterSchema, req.query);
  validateDateRange(filters);

  const rows = await getAuditLogRows(req.user.orgId, filters);
  const result = paginateRows(rows, page, limit);

  res.status(200).json({
    success: true,
    data: result.data,
    pagination: result.pagination,
    message: "Audit logs fetched successfully"
  });
});

const exportAuditLogs = asyncHandler(async (req, res) => {
  const allowedKeys = ["entityType", "entityId", "actorId", "actorRole", "action", "dateFrom", "dateTo", "search"];
  rejectArrayOrObjectQueryParams(req.query, allowedKeys);
  const filters = validatePayload(auditLogFilterSchema.fork(["page", "limit"], (schema) => schema.forbidden()), req.query);
  validateDateRange(filters);

  const rows = await getAuditLogRows(req.user.orgId, filters);

  await createAuditLog({
    req,
    action: "AUDIT_LOG_EXPORTED",
    entityType: "AuditLog",
    entityId: req.user._id,
    before: null,
    after: {
      filters,
      rowCount: Math.min(rows.length, MAX_EXPORT_ROWS),
      totalMatchedRows: rows.length
    }
  });

  const csv = buildExportCsv(rows);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="audit-log.csv"');
  res.status(200).send(csv);
});

module.exports = {
  getAuditLogs,
  exportAuditLogs
};
