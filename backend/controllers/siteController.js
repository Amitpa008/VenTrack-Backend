const { Site, Vendor } = require("../models");
const { buildOrgScopedQuery } = require("../middleware/permissions");
const { createAuditLog } = require("../services/auditService");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");
const {
  Joi,
  rejectArrayOrObjectQueryParams,
  validatePayload,
  parseBooleanLike,
  escapeRegex
} = require("../utils/validators");

const siteCreateSchema = Joi.object({
  name: Joi.string().trim().min(1).max(200).required(),
  state: Joi.string().trim().allow("", null).max(100),
  city: Joi.string().trim().allow("", null).max(100),
  isActive: Joi.boolean()
}).unknown(false);

const siteUpdateSchema = Joi.object({
  name: Joi.string().trim().min(1).max(200),
  state: Joi.string().trim().allow("", null).max(100),
  city: Joi.string().trim().allow("", null).max(100)
}).min(1).unknown(false);

const siteStatusSchema = Joi.object({
  isActive: Joi.boolean().required()
}).unknown(false);

function sanitizeSitePayload(payload) {
  const nextPayload = { ...payload };
  delete nextPayload.orgId;
  return nextPayload;
}

function buildSiteSnapshot(site) {
  return {
    _id: site._id,
    orgId: site.orgId,
    name: site.name,
    state: site.state,
    city: site.city,
    isActive: site.isActive
  };
}

async function ensureUniqueSiteName(req, siteId, name) {
  const existing = await Site.findOne(
    buildOrgScopedQuery(req, {
      name,
      ...(siteId ? { _id: { $ne: siteId } } : {})
    })
  );

  if (existing) {
    throw createHttpError(409, "Site name must be unique within the organisation");
  }
}

const listSites = asyncHandler(async (req, res) => {
  rejectArrayOrObjectQueryParams(req.query, ["isActive", "search"]);

  const query = buildOrgScopedQuery(req, {});
  const filterSchema = Joi.object({
    isActive: Joi.string().valid("true", "false"),
    search: Joi.string().trim().max(200)
  }).unknown(false);
  const filters = validatePayload(filterSchema, req.query);

  if (filters.isActive) {
    query.isActive = filters.isActive === "true";
  }

  if (filters.search) {
    const regex = new RegExp(escapeRegex(filters.search), "i");
    query.$or = [{ name: regex }, { city: regex }, { state: regex }];
  }

  const sites = await Site.find(query).sort({ createdAt: -1 }).lean();

  res.status(200).json({
    success: true,
    data: sites,
    message: "Sites fetched successfully"
  });
});

const createSite = asyncHandler(async (req, res) => {
  const payload = validatePayload(siteCreateSchema, sanitizeSitePayload(req.body));
  await ensureUniqueSiteName(req, null, payload.name);

  const site = new Site({
    ...payload,
    orgId: req.user.orgId
  });

  await site.save();
  await createAuditLog({
    req,
    action: "SITE_CREATED",
    entityType: "Site",
    entityId: site._id,
    before: null,
    after: buildSiteSnapshot(site.toObject())
  });

  res.status(201).json({
    success: true,
    data: site.toJSON(),
    message: "Site created successfully"
  });
});

const getSiteById = asyncHandler(async (req, res) => {
  const site = await Site.findOne(buildOrgScopedQuery(req, { _id: req.params.id })).lean();
  if (!site) {
    throw createHttpError(404, "Site not found");
  }

  res.status(200).json({
    success: true,
    data: site,
    message: "Site fetched successfully"
  });
});

const updateSite = asyncHandler(async (req, res) => {
  const payload = validatePayload(siteUpdateSchema, sanitizeSitePayload(req.body));
  const site = await Site.findOne(buildOrgScopedQuery(req, { _id: req.params.id }));

  if (!site) {
    throw createHttpError(404, "Site not found");
  }

  if (payload.name && payload.name !== site.name) {
    await ensureUniqueSiteName(req, site._id, payload.name);
  }

  const before = buildSiteSnapshot(site.toObject());
  Object.assign(site, payload);
  await site.save();

  await createAuditLog({
    req,
    action: "SITE_UPDATED",
    entityType: "Site",
    entityId: site._id,
    before,
    after: buildSiteSnapshot(site.toObject())
  });

  res.status(200).json({
    success: true,
    data: site.toJSON(),
    message: "Site updated successfully"
  });
});

const updateSiteStatus = asyncHandler(async (req, res) => {
  const payload = validatePayload(siteStatusSchema, sanitizeSitePayload(req.body));
  const force = parseBooleanLike(req.query.force);

  if (req.query.force !== undefined && force === null) {
    throw createHttpError(400, "force must be true or false");
  }

  const site = await Site.findOne(buildOrgScopedQuery(req, { _id: req.params.id }));
  if (!site) {
    throw createHttpError(404, "Site not found");
  }

  if (payload.isActive === false && site.isActive === true && force !== true) {
    const activeVendorCount = await Vendor.countDocuments(
      buildOrgScopedQuery(req, {
        siteIds: site._id,
        status: "Active"
      })
    );

    if (activeVendorCount > 0) {
      throw createHttpError(409, "Site cannot be deactivated while active vendors are mapped unless force=true");
    }
  }

  const before = buildSiteSnapshot(site.toObject());
  site.isActive = payload.isActive;
  await site.save();

  await createAuditLog({
    req,
    action: "SITE_STATUS_CHANGED",
    entityType: "Site",
    entityId: site._id,
    before,
    after: buildSiteSnapshot(site.toObject())
  });

  res.status(200).json({
    success: true,
    data: site.toJSON(),
    message: "Site status updated successfully"
  });
});

module.exports = {
  listSites,
  createSite,
  getSiteById,
  updateSite,
  updateSiteStatus
};
