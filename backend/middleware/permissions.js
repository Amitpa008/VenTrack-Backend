const { Vendor, MonthlySubmission, Document, Deficiency } = require("../models");
const asyncHandler = require("../utils/asyncHandler");
const createHttpError = require("../utils/httpError");

const ROLE_PERMISSIONS = Object.freeze({
  super_admin: [
    "vendor:read",
    "vendor:write",
    "site:read",
    "site:write",
    "vendor:delete",
    "vendor:manualCriticality",
    "submission:read",
    "submission:create",
    "submission:uploadProof",
    "submission:declare",
    "submission:review",
    "submission:markNA",
    "submission:approveNA",
    "document:read",
    "document:upload",
    "document:review",
    "document:delete",
    "deficiency:read",
    "deficiency:create",
    "deficiency:respond",
    "deficiency:assign",
    "deficiency:status",
    "deficiency:close",
    "report:read",
    "user:manage",
    "settings:read",
    "settings:write",
    "auditlog:read"
  ],
  admin: [
    "vendor:read",
    "vendor:write",
    "site:read",
    "site:write",
    "vendor:delete",
    "vendor:manualCriticality",
    "submission:read",
    "submission:create",
    "submission:uploadProof",
    "submission:declare",
    "submission:review",
    "submission:markNA",
    "submission:approveNA",
    "document:read",
    "document:upload",
    "document:review",
    "document:delete",
    "deficiency:read",
    "deficiency:create",
    "deficiency:respond",
    "deficiency:assign",
    "deficiency:status",
    "deficiency:close",
    "report:read",
    "user:manage",
    "settings:read",
    "settings:write",
    "auditlog:read"
  ],
  compliance_officer: [
    "vendor:read",
    "vendor:write",
    "site:read",
    "submission:read",
    "submission:uploadProof",
    "submission:declare",
    "submission:review",
    "submission:markNA",
    "submission:approveNA",
    "document:read",
    "document:upload",
    "document:review",
    "deficiency:read",
    "deficiency:create",
    "deficiency:respond",
    "deficiency:assign",
    "deficiency:status",
    "deficiency:close",
    "report:read"
  ],
  viewer: [
    "vendor:read",
    "site:read",
    "submission:read",
    "document:read",
    "deficiency:read",
    "report:read"
  ],
  vendor_contact: [
    "vendor:read",
    "submission:read",
    "submission:uploadProof",
    "submission:declare",
    "document:read",
    "document:upload",
    "deficiency:read",
    "deficiency:respond"
  ]
});

function getPermissionsForRole(role) {
  return ROLE_PERMISSIONS[role] || [];
}

function hasPermission(role, permission) {
  return getPermissionsForRole(role).includes(permission);
}

function buildOrgScopedQuery(req, filter = {}) {
  return {
    ...filter,
    orgId: req.user.orgId
  };
}

function buildVendorScopedQuery(req, filter = {}) {
  const query = buildOrgScopedQuery(req, filter);

  if (req.user.role === "vendor_contact") {
    query.vendorId = req.user.vendorId;
  }

  return query;
}

async function findOneOrgScoped(model, req, filter = {}, projection) {
  return model.findOne(buildOrgScopedQuery(req, filter), projection);
}

async function resolveVendorIdFromResource(req) {
  if (req.params?.vendorId) {
    return req.params.vendorId;
  }

  if (req.body?.vendorId) {
    return req.body.vendorId;
  }

  if (req.query?.vendorId) {
    return req.query.vendorId;
  }

  const resourceId = req.params?.id;
  if (!resourceId) {
    return null;
  }

  const resourceLookups = [
    {
      match: req.baseUrl?.includes("/vendors") || req.originalUrl?.includes("/vendors"),
      model: Vendor
    },
    {
      match: req.baseUrl?.includes("/submissions") || req.originalUrl?.includes("/submissions"),
      model: MonthlySubmission
    },
    {
      match: req.baseUrl?.includes("/documents") || req.originalUrl?.includes("/documents"),
      model: Document
    },
    {
      match: req.baseUrl?.includes("/deficiencies") || req.originalUrl?.includes("/deficiencies"),
      model: Deficiency
    }
  ];

  const lookup = resourceLookups.find((entry) => entry.match);
  if (!lookup) {
    return null;
  }

  if (lookup.model === Vendor) {
    return resourceId;
  }

  const record = await lookup.model.findOne(buildOrgScopedQuery(req, { _id: resourceId }));
  return record?.vendorId?.toString() || null;
}

const requirePermission = (permission) => {
  return (req, res, next) => {
    if (!req.user || !hasPermission(req.user.role, permission)) {
      next(createHttpError(403, "Insufficient permissions"));
      return;
    }

    next();
  };
};

const requireVendorScope = () => {
  return asyncHandler(async (req, res, next) => {
    if (!req.user || req.user.role !== "vendor_contact") {
      next();
      return;
    }

    const resourceVendorId = await resolveVendorIdFromResource(req);
    if (!resourceVendorId || !req.user.vendorId || resourceVendorId.toString() !== req.user.vendorId.toString()) {
      throw createHttpError(404, "Resource not found");
    }

    next();
  });
};

const requireDifferentNaApprover = () => {
  return asyncHandler(async (req, res, next) => {
    const submission = await MonthlySubmission.findOne(
      buildOrgScopedQuery(req, { _id: req.params.id })
    );

    if (!submission) {
      throw createHttpError(404, "Submission not found");
    }

    const item = submission.items.find((entry) => entry.itemKey === req.params.itemKey);
    if (!item) {
      throw createHttpError(404, "Compliance item not found");
    }

    if (item.naMarkedBy?.toString() === req.user._id.toString()) {
      throw createHttpError(403, "The same user who marked this NA cannot approve it");
    }

    next();
  });
};

module.exports = {
  ROLE_PERMISSIONS,
  getPermissionsForRole,
  hasPermission,
  buildOrgScopedQuery,
  buildVendorScopedQuery,
  findOneOrgScoped,
  resolveVendorIdFromResource,
  requirePermission,
  requireVendorScope,
  requireDifferentNaApprover
};
