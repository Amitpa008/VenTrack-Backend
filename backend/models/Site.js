const mongoose = require("mongoose");
const { buildBaseTransform } = require("./helpers");

const siteSchema = new mongoose.Schema(
  {
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organisation",
      required: true,
      index: true
    },
    name: {
      type: String,
      required: true,
      trim: true
    },
    state: {
      type: String,
      trim: true
    },
    city: {
      type: String,
      trim: true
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

siteSchema.index({ orgId: 1, name: 1 }, { unique: true });
siteSchema.index({ orgId: 1, isActive: 1 });
siteSchema.set("toJSON", buildBaseTransform());

module.exports = mongoose.model("Site", siteSchema);
