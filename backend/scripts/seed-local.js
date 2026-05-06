const path = require("node:path");
const dotenv = require("dotenv");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");

dotenv.config({ path: path.join(__dirname, "..", ".env") });

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to run local seed script when NODE_ENV=production.");
  process.exit(1);
}

const { connectDatabase, disconnectDatabase } = require("../config/db");
const { Organisation, OrgSettings, User } = require("../models");

const LOCAL_ORG_NAME = "VendorTrack Local";
const LOCAL_ADMIN_EMAIL = "admin@vendortrack.local";
const LOCAL_ADMIN_PASSWORD = "ChangeMe@12345";

async function ensureOrganisation() {
  let organisation = await Organisation.findOne({ name: LOCAL_ORG_NAME });

  if (!organisation) {
    organisation = await Organisation.create({
      name: LOCAL_ORG_NAME,
      shortName: "VendorTrack",
      industry: "Other",
      isActive: true
    });
    console.log(`Created organisation ${LOCAL_ORG_NAME}.`);
  } else {
    console.log(`Organisation ${LOCAL_ORG_NAME} already exists.`);
  }

  return organisation;
}

async function ensureOrgSettings(orgId) {
  let settings = await OrgSettings.findOne({ orgId });

  if (!settings) {
    settings = await OrgSettings.create({
      orgId,
      monthlyComplianceDueDay: 15,
      proofReminderDaysBeforeDue: 7,
      documentExpiryAlertThresholdDays: 30,
      autoGenerateSubmissions: true,
      defaultComplianceItems: ["EPF", "ESIC"],
      declarationRequired: true,
      workersModuleEnabled: false,
      deficiencyAutoEscalateAfterDays: 14,
      timezone: "Asia/Kolkata",
      notificationLogRetentionDays: 90
    });
    console.log("Created default organisation settings.");
  } else {
    console.log("Organisation settings already exist.");
  }

  return settings;
}

async function ensureAdminUser(orgId) {
  let user = await User.findOne({ email: LOCAL_ADMIN_EMAIL });

  if (!user) {
    const passwordHash = await bcrypt.hash(LOCAL_ADMIN_PASSWORD, 12);
    user = await User.create({
      name: "VendorTrack Admin",
      email: LOCAL_ADMIN_EMAIL,
      passwordHash,
      role: "admin",
      orgId,
      vendorId: null,
      isActive: true,
      mfaEnabled: false
    });
    console.log(`Created admin user ${LOCAL_ADMIN_EMAIL}.`);
  } else {
    console.log(`Admin user ${LOCAL_ADMIN_EMAIL} already exists.`);
  }

  return user;
}

async function main() {
  try {
    await connectDatabase();
    console.log(`Connected to ${mongoose.connection.host}/${mongoose.connection.name}`);

    const organisation = await ensureOrganisation();
    await ensureOrgSettings(organisation._id);
    await ensureAdminUser(organisation._id);

    if (process.env.NODE_ENV === "development") {
      console.log("");
      console.log("Local admin credentials:");
      console.log(`Email: ${LOCAL_ADMIN_EMAIL}`);
      console.log(`Password: ${LOCAL_ADMIN_PASSWORD}`);
    }
  } catch (error) {
    console.error("Failed to seed local data:", error);
    process.exitCode = 1;
  } finally {
    await disconnectDatabase();
  }
}

main();
