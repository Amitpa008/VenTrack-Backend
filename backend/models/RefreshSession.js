const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const refreshSessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true
    },
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    tokenHash: {
      type: String,
      required: true,
      select: false
    },
    deviceId: {
      type: String,
      trim: true
    },
    userAgent: {
      type: String,
      trim: true
    },
    ipAddress: {
      type: String,
      trim: true
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true
    },
    revokedAt: {
      type: Date,
      default: null
    },
    rotatedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

refreshSessionSchema.index({ userId: 1, revokedAt: 1, expiresAt: 1 });
refreshSessionSchema.index({ orgId: 1, userId: 1 });
refreshSessionSchema.set("toJSON", buildBaseTransform(["tokenHash"]));

module.exports = mongoose.model("RefreshSession", refreshSessionSchema);
