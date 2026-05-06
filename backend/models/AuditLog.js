const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const auditLogSchema = new mongoose.Schema(
  {
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    actorRole: {
      type: String,
      trim: true
    },
    action: {
      type: String,
      required: true,
      trim: true
    },
    entityType: {
      type: String,
      enum: [
        "Vendor",
        "Site",
        "MonthlySubmission",
        "Document",
        "Deficiency",
        "User",
        "AuditLog",
        "Organisation",
        "OrgSettings",
        "RefreshSession",
        "NotificationLog"
      ],
      required: true
    },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true
    },
    before: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    after: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    ipAddress: {
      type: String,
      trim: true
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: true
  }
);

auditLogSchema.index({ orgId: 1, timestamp: -1 });
auditLogSchema.index({ orgId: 1, entityType: 1, entityId: 1 });
auditLogSchema.index({ orgId: 1, actorId: 1, timestamp: -1 });
auditLogSchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("AuditLog", auditLogSchema);
