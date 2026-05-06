const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const documentSchema = new mongoose.Schema(
  {
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      index: true
    },
    documentType: {
      type: String,
      enum: ["ComplianceProof", "Licence", "Contract", "Declaration", "Other"],
      required: true
    },
    documentSubType: {
      type: String,
      trim: true,
      required: true
    },
    month: {
      type: String,
      match: /^\d{4}-(0[1-9]|1[0-2])$/
    },
    fileName: {
      type: String,
      required: true,
      trim: true
    },
    s3Key: {
      type: String,
      trim: true
    },
    s3QuarantineKey: {
      type: String,
      trim: true
    },
    mimeType: {
      type: String,
      required: true,
      trim: true
    },
    fileSizeBytes: {
      type: Number,
      required: true,
      min: 0
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    scanStatus: {
      type: String,
      enum: ["PendingScan", "Clean", "Infected", "ScanFailed", "Quarantined"],
      default: "PendingScan"
    },
    scannedAt: {
      type: Date,
      default: null
    },
    expiryDate: {
      type: Date,
      default: null
    },
    expiryAlertSent: {
      type: Boolean,
      default: false
    },
    reviewStatus: {
      type: String,
      enum: ["Pending", "Approved", "Rejected"],
      default: "Pending"
    },
    reviewNotes: {
      type: String,
      trim: true
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    reviewedAt: {
      type: Date,
      default: null
    },
    versionNumber: {
      type: Number,
      default: 1,
      min: 1
    },
    isCurrentVersion: {
      type: Boolean,
      default: true
    },
    supersedesDocumentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      default: null
    },
    isDeleted: {
      type: Boolean,
      default: false
    },
    deletedAt: {
      type: Date,
      default: null
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    }
  },
  {
    timestamps: true
  }
);

documentSchema.index({ orgId: 1, vendorId: 1, isCurrentVersion: 1, isDeleted: 1 });
documentSchema.index({ orgId: 1, month: 1 });
documentSchema.index({ orgId: 1, expiryDate: 1 });
documentSchema.index({ orgId: 1, documentType: 1, documentSubType: 1 });
documentSchema.index({ orgId: 1, scanStatus: 1 });
documentSchema.set("toJSON", buildBaseTransform(["s3Key", "s3QuarantineKey"]));

module.exports = mongoose.model("Document", documentSchema);
