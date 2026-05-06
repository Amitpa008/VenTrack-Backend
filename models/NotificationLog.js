const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const notificationLogSchema = new mongoose.Schema(
  {
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    recipientUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    recipientEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true
    },
    notificationType: {
      type: String,
      required: true,
      trim: true
    },
    entityType: {
      type: String,
      enum: ["MonthlySubmission", "Document", "Deficiency", "Vendor"],
      required: true
    },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true
    },
    status: {
      type: String,
      enum: ["Pending", "Sent", "Failed", "Retried"],
      default: "Pending"
    },
    attemptCount: {
      type: Number,
      default: 0,
      min: 0
    },
    lastAttemptAt: {
      type: Date,
      default: null
    },
    error: {
      type: String,
      trim: true
    },
    sentAt: {
      type: Date,
      default: null
    },
    context: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    }
  },
  {
    timestamps: true
  }
);

notificationLogSchema.index({ orgId: 1, status: 1, lastAttemptAt: 1 });
notificationLogSchema.index({ orgId: 1, notificationType: 1, createdAt: -1 });
notificationLogSchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("NotificationLog", notificationLogSchema);
