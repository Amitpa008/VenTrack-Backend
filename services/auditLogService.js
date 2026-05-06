const { AuditLog } = require("../models");
const createHttpError = require("../utils/httpError");
const { escapeRegex } = require("../utils/validators");

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_EXPORT_ROWS = 5000;

const REDACTED_VALUE = "[REDACTED]";
const SENSITIVE_KEY_PATTERN = /(password|token|secret|aadhaar|pan|bank|s3key|s3quarantinekey)/i;

function isValidDate(value) {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function parseDateBoundary(value, endOfDay = false) {
  const parsed = new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
  if (!isValidDate(parsed)) {
    throw createHttpError(400, "Invalid date filter");
  }

  return parsed;
}

function buildAuditLogFilter(orgId, filters = {}) {
  const query = { orgId };

  if (filters.entityType) {
    query.entityType = filters.entityType;
  }

  if (filters.entityId) {
    query.entityId = filters.entityId;
  }

  if (filters.actorId) {
    query.actorId = filters.actorId;
  }

  if (filters.actorRole) {
    query.actorRole = filters.actorRole;
  }

  if (filters.action) {
    query.action = filters.action;
  }

  if (filters.dateFrom || filters.dateTo) {
    query.timestamp = {};
    if (filters.dateFrom) {
      query.timestamp.$gte = parseDateBoundary(filters.dateFrom);
    }
    if (filters.dateTo) {
      query.timestamp.$lte = parseDateBoundary(filters.dateTo, true);
    }
  }

  if (filters.search) {
    const pattern = new RegExp(escapeRegex(filters.search), "i");
    query.$or = [
      { action: pattern },
      { actorRole: pattern },
      { entityType: pattern },
      { ipAddress: pattern }
    ];
  }

  return query;
}

function redactSensitiveValue(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => redactSensitiveValue(entry));
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value && typeof value === "object") {
    return Object.entries(value).reduce((result, [key, entryValue]) => {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = REDACTED_VALUE;
        return result;
      }

      result[key] = redactSensitiveValue(entryValue);
      return result;
    }, {});
  }

  return value;
}

function sanitizeAuditLogRow(row) {
  return {
    timestamp: row.timestamp || row.createdAt || null,
    actorId: row.actorId || null,
    actorRole: row.actorRole || null,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId || null,
    before: redactSensitiveValue(row.before),
    after: redactSensitiveValue(row.after),
    ipAddress: row.ipAddress || null
  };
}

async function getAuditLogRows(orgId, filters = {}) {
  const query = buildAuditLogFilter(orgId, filters);
  const rows = await AuditLog.find(query).sort({ timestamp: -1 }).lean();
  return rows.map((row) => sanitizeAuditLogRow(row));
}

function paginateRows(rows, page = DEFAULT_PAGE, limit = DEFAULT_LIMIT) {
  const total = rows.length;
  const pageCount = total === 0 ? 0 : Math.ceil(total / limit);
  const startIndex = (page - 1) * limit;
  const endIndex = startIndex + limit;

  return {
    data: rows.slice(startIndex, endIndex),
    pagination: {
      page,
      limit,
      total,
      pageCount
    }
  };
}

module.exports = {
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_EXPORT_ROWS,
  buildAuditLogFilter,
  redactSensitiveValue,
  sanitizeAuditLogRow,
  getAuditLogRows,
  paginateRows
};
