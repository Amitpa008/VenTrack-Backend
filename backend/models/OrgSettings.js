const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const orgSettingsSchema = new mongoose.Schema(
  {
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      unique: true,
      index: true
    },
    monthlyComplianceDueDay: {
      type: Number,
      min: 1,
      max: 28,
      default: 15
    },
    proofReminderDaysBeforeDue: {
      type: Number,
      min: 0,
      default: 7
    },
    documentExpiryAlertThresholdDays: {
      type: Number,
      min: 0,
      default: 30
    },
    autoGenerateSubmissions: {
      type: Boolean,
      default: true
    },
    defaultComplianceItems: {
      type: [
        {
          type: String,
          enum: ["EPF", "ESIC", "PT", "LWF", "CLRA", "POSH"]
        }
      ],
      default: ["EPF", "ESIC"]
    },
    declarationRequired: {
      type: Boolean,
      default: true
    },
    workersModuleEnabled: {
      type: Boolean,
      default: false
    },
    deficiencyAutoEscalateAfterDays: {
      type: Number,
      min: 0,
      default: 14
    },
    timezone: {
      type: String,
      default: "Asia/Kolkata",
      trim: true
    },
    organisationLogoDocumentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      default: null
    },
    notificationLogRetentionDays: {
      type: Number,
      min: 1,
      default: 90
    }
  },
  {
    timestamps: true
  }
);

orgSettingsSchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("OrgSettings", orgSettingsSchema);
