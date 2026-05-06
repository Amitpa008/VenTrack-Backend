const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const deficiencyEventSchema = new mongoose.Schema(
  {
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
      enum: ["Created", "StatusChanged", "CommentAdded", "ResponseSubmitted", "FileAttached", "Assigned", "Escalated"],
      required: true
    },
    comment: {
      type: String,
      trim: true
    },
    fileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      default: null
    },
    newStatus: {
      type: String,
      trim: true
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    _id: false
  }
);

const deficiencySchema = new mongoose.Schema(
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
    month: {
      type: String,
      match: /^\d{4}-(0[1-9]|1[0-2])$/
    },
    deficiencyType: {
      type: String,
      enum: ["MissingProof", "ExpiredLicence", "ExpiredContract", "MissingDeclaration", "IncidentUndisclosed", "NANotApproved", "Other"],
      required: true
    },
    complianceItem: {
      type: String,
      enum: ["EPF", "ESIC", "PT", "LWF", "CLRA", "POSH", "Declaration", "Incident", "LabourLicence", "Contract"],
      required: true
    },
    description: {
      type: String,
      required: true,
      trim: true
    },
    severity: {
      type: String,
      enum: ["Low", "Medium", "High", "Critical"],
      required: true
    },
    status: {
      type: String,
      enum: ["Open", "Assigned", "Response Submitted", "Accepted", "Rejected", "Closed", "Escalated"],
      default: "Open"
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    resolvedAt: {
      type: Date,
      default: null
    },
    autoCreated: {
      type: Boolean,
      default: false
    },
    timeline: {
      type: [deficiencyEventSchema],
      default: []
    }
  },
  {
    timestamps: true
  }
);

deficiencySchema.index({ orgId: 1, vendorId: 1, status: 1 });
deficiencySchema.index({ orgId: 1, severity: 1, status: 1 });
deficiencySchema.index({ orgId: 1, month: 1 });
deficiencySchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("Deficiency", deficiencySchema);
