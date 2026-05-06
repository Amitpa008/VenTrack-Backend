const { OrgSettings } = require("../models");
const { buildOrgScopedQuery } = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const { Joi, rejectArrayOrObjectQueryParams, validatePayload } = require("../utils/validators");

const allowedComplianceItems = ["EPF", "ESIC", "PT", "LWF", "CLRA", "POSH"];

const settingsPatchSchema = Joi.object({
  monthlyComplianceDueDay: Joi.number().integer().min(1).max(28),
  proofReminderDaysBeforeDue: Joi.number().integer().min(0),
  documentExpiryAlertThresholdDays: Joi.number().integer().min(0),
  autoGenerateSubmissions: Joi.boolean(),
  defaultComplianceItems: Joi.array().items(Joi.string().valid(...allowedComplianceItems)).min(1),
  deficiencyAutoEscalateAfterDays: Joi.number().integer().min(0),
  timezone: Joi.string().trim().min(1).max(100),
  notificationLogRetentionDays: Joi.number().integer().min(1),
  declarationRequired: Joi.boolean(),
  workersModuleEnabled: Joi.boolean()
}).min(1).unknown(false);

function buildSettingsSnapshot(settings) {
  return {
    _id: settings._id,
    orgId: settings.orgId,
    monthlyComplianceDueDay: settings.monthlyComplianceDueDay,
    proofReminderDaysBeforeDue: settings.proofReminderDaysBeforeDue,
    documentExpiryAlertThresholdDays: settings.documentExpiryAlertThresholdDays,
    autoGenerateSubmissions: settings.autoGenerateSubmissions,
    defaultComplianceItems: settings.defaultComplianceItems,
    declarationRequired: settings.declarationRequired,
    workersModuleEnabled: settings.workersModuleEnabled,
    deficiencyAutoEscalateAfterDays: settings.deficiencyAutoEscalateAfterDays,
    timezone: settings.timezone,
    notificationLogRetentionDays: settings.notificationLogRetentionDays
  };
}

function validateIanaTimezone(timezone) {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch (error) {
    return false;
  }
}

async function ensureOrgSettings(req) {
  let settings = await OrgSettings.findOne(buildOrgScopedQuery(req, {}));

  if (!settings) {
    settings = new OrgSettings({
      orgId: req.user.orgId,
      declarationRequired: true,
      workersModuleEnabled: false
    });
    await settings.save();
  }

  return settings;
}

const getSettings = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, []);
  const settings = await ensureOrgSettings(req);

  res.status(200).json({
    success: true,
    data: settings.toJSON(),
    message: "Settings fetched successfully"
  });
});

const updateSettings = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, []);
  const payload = validatePayload(settingsPatchSchema, req.body || {});

  if (payload.declarationRequired === false) {
    throw createHttpError(400, "declarationRequired cannot be disabled");
  }

  if (payload.workersModuleEnabled === true) {
    throw createHttpError(400, "workersModuleEnabled cannot be enabled in MVP");
  }

  if (payload.defaultComplianceItems && payload.defaultComplianceItems.includes("Declaration")) {
    throw createHttpError(400, "defaultComplianceItems cannot include Declaration");
  }

  if (payload.timezone && !validateIanaTimezone(payload.timezone)) {
    throw createHttpError(400, "timezone must be a valid IANA timezone");
  }

  const settings = await ensureOrgSettings(req);
  const before = buildSettingsSnapshot(settings.toObject());

  Object.assign(settings, {
    ...payload,
    declarationRequired: true,
    workersModuleEnabled: false
  });

  await settings.save();

  await createAuditLog({
    req,
    action: "SETTINGS_UPDATED",
    entityType: "User",
    entityId: req.user._id,
    before,
    after: buildSettingsSnapshot(settings.toObject())
  });

  res.status(200).json({
    success: true,
    data: settings.toJSON(),
    message: "Settings updated successfully"
  });
});

module.exports = {
  getSettings,
  updateSettings
};
