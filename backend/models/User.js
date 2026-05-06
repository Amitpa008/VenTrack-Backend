const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true
    },
    phoneNumber: {
      type: String,
      trim: true,
      default: null
    },
    passwordHash: {
      type: String,
      required: true,
      select: false
    },
    role: {
      type: String,
      enum: ["super_admin", "admin", "compliance_officer", "viewer", "vendor_contact"],
      required: true
    },
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      default: null
    },
    isActive: {
      type: Boolean,
      default: true
    },
    lastLogin: {
      type: Date,
      default: null
    },
    mfaEnabled: {
      type: Boolean,
      default: false
    },
    mfaSecret: {
      type: String,
      select: false
    },
    failedLoginCount: {
      type: Number,
      default: 0
    },
    lockedUntil: {
      type: Date,
      default: null
    },
    passwordResetToken: {
      type: String,
      select: false
    },
    passwordResetExpiry: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

userSchema.index({ orgId: 1, role: 1 });
userSchema.index(
  { vendorId: 1 },
  {
    partialFilterExpression: { vendorId: { $type: "objectId" } }
  }
);
userSchema.set(
  "toJSON",
  buildBaseTransform([
    "passwordHash",
    "mfaSecret",
    "passwordResetToken",
    "failedLoginCount",
    "lockedUntil",
    "passwordResetExpiry"
  ])
);

module.exports = mongoose.model("User", userSchema);
