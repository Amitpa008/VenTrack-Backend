const { AuditLog } = require("../models");

async function createAuditLog({
  req,
  action,
  entityType,
  entityId,
  before = null,
  after = null
}) {
  return AuditLog.create({
    orgId: req.user.orgId,
    actorId: req.user._id,
    actorRole: req.user.role,
    action,
    entityType,
    entityId,
    before,
    after,
    ipAddress: req.ip || req.socket?.remoteAddress || null
  });
}

async function createSystemAuditLog({
  orgId,
  action,
  entityType,
  entityId,
  before = null,
  after = null
}) {
  return AuditLog.create({
    orgId,
    actorId: null,
    actorRole: "system",
    action,
    entityType,
    entityId,
    before,
    after,
    ipAddress: null
  });
}

module.exports = {
  createAuditLog,
  createSystemAuditLog
};
