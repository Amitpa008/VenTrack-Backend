const { MonthlySubmission, Vendor, OrgSettings } = require("../models");
const { buildOrgScopedQuery } = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const { Joi, rejectArrayOrObjectQueryParams, validatePayload } = require("../utils/validators");

const ITEM_KEY_TO_VENDOR_FLAG = Object.freeze({
  EPF: "epf",
  ESIC: "esic",
  PT: "pt",
  LWF: "lwf",
  CLRA: "clra",
  POSH: "posh"
});

const ITEM_PERIODICITY = Object.freeze({
  EPF: "Monthly",
  ESIC: "Monthly",
  PT: "Monthly",
  LWF: "HalfYearly",
  POSH: "Annual",
  CLRA: "Monthly"
});

const resolveSchema = Joi.object({
  orgId: Joi.any(),
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  itemKey: Joi.string().valid("EPF", "ESIC", "PT", "LWF", "CLRA", "POSH").required(),
  periodType: Joi.string().valid("Monthly", "Quarterly", "HalfYearly", "Annual").required(),
  year: Joi.number().integer().min(2000).max(2100).required(),
  month: Joi.number().integer().min(1).max(12),
  quarter: Joi.string().valid("Q1", "Q2", "Q3", "Q4"),
  half: Joi.string().valid("H1", "H2")
}).unknown(false);

function monthStringForTimezone(timezone, now = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit"
  });
  const parts = formatter.formatToParts(now);
  const year = parts.find((part) => part.type === "year").value;
  const month = parts.find((part) => part.type === "month").value;
  return `${year}-${month}`;
}

function dueDateForMonth(month, dueDay, timezone) {
  const [year, monthNumber] = month.split("-").map(Number);
  const localDate = new Date(Date.UTC(year, monthNumber - 1, dueDay, 0, 0, 0));
  const localized = new Date(localDate.toLocaleString("en-US", { timeZone: timezone }));
  const utcOffsetMs = localDate.getTime() - localized.getTime();
  return new Date(localDate.getTime() + utcOffsetMs);
}

function deriveSubmissionItems(vendor, settings) {
  const defaults = settings.defaultComplianceItems || ["EPF", "ESIC"];

  return defaults
    .filter((itemKey) => {
      const vendorFlag = ITEM_KEY_TO_VENDOR_FLAG[itemKey];
      if (!vendorFlag) {
        return false;
      }

      return vendor.applicableCompliances?.[vendorFlag] === true;
    })
    .map((itemKey) => ({
      itemKey,
      itemLabel: itemKey,
      applicable: true,
      status: "Pending",
      reviewStatus: "Pending",
      naApprovalStatus: "Pending"
    }));
}

async function loadOrgSettings(req) {
  let settings = await OrgSettings.findOne(buildOrgScopedQuery(req, {}));
  if (!settings) {
    settings = {
      defaultComplianceItems: ["EPF", "ESIC"],
      monthlyComplianceDueDay: 15,
      timezone: "Asia/Kolkata"
    };
  }

  return settings;
}

async function loadVendorForResolve(req, vendorId) {
  const effectiveVendorId = req.user.role === "vendor_contact" ? req.user.vendorId : vendorId;
  if (!effectiveVendorId) {
    throw createHttpError(400, "vendorId is required for this role");
  }

  const vendor = await Vendor.findOne(buildOrgScopedQuery(req, { _id: effectiveVendorId }));
  if (!vendor) {
    throw createHttpError(404, "Vendor not found");
  }

  if (req.user.role === "vendor_contact" && vendor._id.toString() !== req.user.vendorId?.toString()) {
    throw createHttpError(404, "Vendor not found");
  }

  return vendor;
}

function buildMonthlyValue(payload) {
  const month = String(payload.month).padStart(2, "0");
  return `${payload.year}-${month}`;
}

const resolveVendorFiling = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.body || {}, ["orgId", "vendorId", "itemKey", "periodType", "year", "month", "quarter", "half"]);
  const payload = validatePayload(resolveSchema, req.body || {});
  const vendor = await loadVendorForResolve(req, payload.vendorId);
  const settings = await loadOrgSettings(req);

  if (payload.periodType !== ITEM_PERIODICITY[payload.itemKey]) {
    res.status(200).json({
      success: true,
      data: {
        supported: false,
        route: null,
        message: "This periodicity is not enabled in this MVP configuration."
      },
      message: "This periodicity is not enabled in this MVP configuration."
    });
    return;
  }

  if (payload.periodType !== "Monthly") {
    res.status(200).json({
      success: true,
      data: {
        supported: false,
        route: null,
        message: "This periodicity is not enabled in this MVP configuration."
      },
      message: "This periodicity is not enabled in this MVP configuration."
    });
    return;
  }

  if (!payload.month) {
    throw createHttpError(400, "month is required for Monthly filing resolution");
  }

  const resolvedMonth = buildMonthlyValue(payload);
  const currentMonth = monthStringForTimezone(settings.timezone);
  if (resolvedMonth > currentMonth) {
    throw createHttpError(400, "Future filing period is not available yet.");
  }

  const monthlyQuery = buildOrgScopedQuery(req, {
    vendorId: vendor._id,
    month: resolvedMonth
  });

  let submission = await MonthlySubmission.findOne(monthlyQuery);
  let created = false;

  if (!submission) {
    if (vendor.status !== "Active") {
      throw createHttpError(400, "Vendor filing is available only for active vendors.");
    }

    const items = deriveSubmissionItems(vendor, settings);
    if (!items.some((item) => item.itemKey === payload.itemKey)) {
      res.status(200).json({
        success: true,
        data: {
          supported: true,
          configured: false,
          route: null,
          message: "Not configured for this vendor/period."
        },
        message: "Not configured for this vendor/period."
      });
      return;
    }

    submission = new MonthlySubmission({
      orgId: req.user.orgId,
      vendorId: vendor._id,
      month: resolvedMonth,
      dueDate: dueDateForMonth(resolvedMonth, settings.monthlyComplianceDueDay, settings.timezone),
      overallStatus: "Pending",
      items,
      declaration: {
        status: "Pending",
        documentId: null,
        snapshot: null
      }
    });

    await submission.save();
    created = true;

    await createAuditLog({
      req,
      action: "VENDOR_FILING_SUBMISSION_CREATED",
      entityType: "MonthlySubmission",
      entityId: submission._id,
      before: null,
      after: {
        vendorId: vendor._id,
        month: resolvedMonth,
        itemKeys: submission.items.map((item) => item.itemKey)
      }
    });
  }

  const item = submission.items.find((entry) => entry.itemKey === payload.itemKey);
  if (!item) {
    res.status(200).json({
      success: true,
      data: {
        supported: true,
        configured: false,
        route: null,
        submissionId: submission._id,
        message: "Not configured for this vendor/period."
      },
      message: "Not configured for this vendor/period."
    });
    return;
  }

  await createAuditLog({
    req,
    action: "VENDOR_FILING_RESOLVED",
    entityType: "MonthlySubmission",
    entityId: submission._id,
    before: null,
    after: {
      submissionId: submission._id,
      vendorId: vendor._id,
      itemKey: payload.itemKey,
      periodType: payload.periodType,
      month: resolvedMonth,
      created
    }
  });

  res.status(200).json({
    success: true,
    data: {
      supported: true,
      configured: true,
      created,
      submissionId: submission._id,
      itemKey: payload.itemKey,
      month: resolvedMonth,
      route: `/monthly-compliance/${submission._id}/items/${payload.itemKey}`
    },
    message: "Vendor filing resolved successfully"
  });
});

module.exports = {
  resolveVendorFiling
};
