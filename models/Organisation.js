const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const organisationSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    shortName: {
      type: String,
      trim: true
    },
    industry: {
      type: String,
      enum: ["Manufacturing", "IT", "Financial", "Retail", "Other"],
      default: "Other"
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true
  }
);

organisationSchema.index({ isActive: 1 });
organisationSchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("Organisation", organisationSchema);
