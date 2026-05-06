const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const vendorSchema = new mongoose.Schema(
  {
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    vendorName: {
      type: String,
      required: true,
      trim: true
    },
    legalName: {
      type: String,
      trim: true
    },
    vendorType: {
      type: String,
      enum: ["Security", "Housekeeping", "Facility", "Manpower", "Payroll", "Canteen", "Transport", "Other"],
      default: "Other"
    },
    siteIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Site"
      }
    ],
    departmentOwner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    complianceOwner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    natureOfWork: {
      type: String,
      trim: true
    },
    workerCountRange: {
      type: String,
      enum: ["1-10", "11-20", "21-50", "51-100", "100+"]
    },
    contractStartDate: {
      type: Date,
      default: null
    },
    contractEndDate: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: ["Draft", "Active", "Suspended", "Terminated"],
      default: "Draft"
    },
    riskScore: {
      type: Number,
      default: 0
    },
    riskLevel: {
      type: String,
      enum: ["Low", "Medium", "High", "Critical"],
      default: "Low"
    },
    manualCriticality: {
      type: String,
      enum: ["None", "Low", "Medium", "High", "Critical"],
      default: "None"
    },
    applicableCompliances: {
      epf: { type: Boolean, default: true },
      esic: { type: Boolean, default: true },
      pt: { type: Boolean, default: false },
      lwf: { type: Boolean, default: false },
      clra: { type: Boolean, default: false },
      posh: { type: Boolean, default: false }
    },
    notes: {
      type: String,
      trim: true
    }
  },
  {
    timestamps: true
  }
);

vendorSchema.index({ orgId: 1, vendorName: 1 });
vendorSchema.index({ orgId: 1, status: 1 });
vendorSchema.index({ orgId: 1, vendorType: 1 });
vendorSchema.index({ orgId: 1, riskLevel: 1, riskScore: -1 });
vendorSchema.index({ orgId: 1, contractEndDate: 1 });
vendorSchema.index({ siteIds: 1 });
vendorSchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("Vendor", vendorSchema);
