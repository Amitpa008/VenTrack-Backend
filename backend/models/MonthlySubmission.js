const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const complianceItemSchema = new mongoose.Schema(
  {
    itemKey: {
      type: String,
      required: true,
      enum: [
        "EPF",
        "ESIC",
        "PT",
        "LWF",
        "CLRA",
        "POSH",
        "INCIDENT",
        "PSARA",
        "FSSAI",
        "BOCW",
        "INSURANCE",
        "CUSTOM"
      ]
    },
    itemLabel: {
      type: String,
      trim: true
    },
    applicable: {
      type: Boolean,
      default: true
    },
    status: {
      type: String,
      enum: ["Pending", "Submitted", "Approved", "Rejected", "NA"],
      default: "Pending"
    },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      default: null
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
    rejectionReason: {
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
    naReason: {
      type: String,
      trim: true
    },
    naMarkedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    naMarkedAt: {
      type: Date,
      default: null
    },
    naApprovalStatus: {
      type: String,
      enum: ["Pending", "Approved", "Rejected"],
      default: "Pending"
    },
    naReviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    naReviewedAt: {
      type: Date,
      default: null
    },
    uniqueIdentifierNumber: {
      type: String,
      trim: true
    },
    activityName: {
      type: String,
      trim: true
    },
    activityDescription: {
      type: String,
      trim: true
    },
    category: {
      type: String,
      trim: true
    },
    actOrRule: {
      type: String,
      trim: true
    },
    periodicity: {
      type: String,
      trim: true
    },
    consequence: {
      type: String,
      trim: true
    },
    completionDate: {
      type: Date,
      default: null
    },
    comments: {
      type: [
        new mongoose.Schema(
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
            comment: {
              type: String,
              trim: true,
              required: true
            },
            createdAt: {
              type: Date,
              default: Date.now
            }
          },
          {
            _id: false
          }
        )
      ],
      default: []
    }
  },
  {
    _id: false
  }
);

const declarationSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["Pending", "Submitted", "Approved", "Rejected"],
      default: "Pending"
    },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      default: null
    },
    snapshot: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    version: {
      type: String,
      trim: true
    },
    submittedAt: {
      type: Date,
      default: null
    },
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    authorisedSignatory: {
      type: String,
      trim: true
    },
    authorisedEmail: {
      type: String,
      trim: true
    },
    ipAddress: {
      type: String,
      trim: true
    }
  },
  {
    _id: false
  }
);

const monthlySubmissionSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      index: true
    },
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    month: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])$/
    },
    dueDate: {
      type: Date,
      default: null
    },
    overallStatus: {
      type: String,
      enum: ["Pending", "In Progress", "Submitted", "Approved", "Rejected", "Overdue"],
      default: "Pending"
    },
    items: {
      type: [complianceItemSchema],
      default: []
    },
    declaration: {
      type: declarationSchema,
      default: () => ({})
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
    reviewNotes: {
      type: String,
      trim: true
    },
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    submittedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

monthlySubmissionSchema.index({ orgId: 1, vendorId: 1, month: 1 }, { unique: true });
monthlySubmissionSchema.index({ orgId: 1, month: 1, overallStatus: 1 });
monthlySubmissionSchema.index({ vendorId: 1, month: 1 });

monthlySubmissionSchema.pre("validate", function validateNaReason(next) {
  const invalidItem = this.items.find(
    (item) => item.status === "NA" && (!item.naReason || item.naReason.trim().length < 20)
  );

  if (invalidItem) {
    next(new Error(`NA reason must be at least 20 characters for item ${invalidItem.itemKey}.`));
    return;
  }

  next();
});

monthlySubmissionSchema.methods.getItem = function getItem(itemKey) {
  return this.items.find((item) => item.itemKey === itemKey) || null;
};

monthlySubmissionSchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("MonthlySubmission", monthlySubmissionSchema);
