const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");

const notificationService = require("../services/notificationService");
const scheduledJobService = require("../services/scheduledJobService");
const emailService = require("../services/emailService");
const {
  OrgSettings,
  NotificationLog,
  MonthlySubmission,
  Document,
  Deficiency,
  Vendor,
  User,
  AuditLog,
  Organisation
} = require("../models");

const originalMethods = {
  settingsFindOne: OrgSettings.findOne,
  notificationFind: NotificationLog.find,
  notificationUpdateOne: NotificationLog.updateOne,
  notificationDeleteMany: NotificationLog.deleteMany,
  notificationSave: NotificationLog.prototype.save,
  submissionFind: MonthlySubmission.find,
  submissionFindOne: MonthlySubmission.findOne,
  submissionFindById: MonthlySubmission.findById,
  submissionSave: MonthlySubmission.prototype.save,
  documentFind: Document.find,
  documentFindById: Document.findById,
  documentSave: Document.prototype.save,
  deficiencyFind: Deficiency.find,
  deficiencyFindById: Deficiency.findById,
  deficiencySave: Deficiency.prototype.save,
  vendorFind: Vendor.find,
  vendorFindOne: Vendor.findOne,
  userFind: User.find,
  userFindOne: User.findOne,
  auditCreate: AuditLog.create
};

const state = {
  settings: [],
  notifications: [],
  submissions: [],
  documents: [],
  deficiencies: [],
  vendors: [],
  users: [],
  auditLogs: []
};

function toPlain(value) {
  if (!value) {
    return value;
  }

  if (typeof value.toObject === "function") {
    return value.toObject();
  }

  return { ...value };
}

function cloneArray(values) {
  return values.map((value) => toPlain(value));
}

function compareValues(actual, expected) {
  const isPlainObject =
    expected &&
    typeof expected === "object" &&
    !Array.isArray(expected) &&
    Object.getPrototypeOf(expected) === Object.prototype;

  if (isPlainObject) {
    if ("$in" in expected) {
      const actualValues = Array.isArray(actual) ? actual.map(String) : [String(actual)];
      return expected.$in.map(String).some((candidate) => actualValues.includes(candidate));
    }

    if ("$lt" in expected) {
      return new Date(actual).getTime() < expected.$lt.getTime();
    }

    return false;
  }

  if (Array.isArray(actual)) {
    return actual.map(String).includes(String(expected));
  }

  if (actual && typeof actual.toString === "function" && expected && typeof expected.toString === "function") {
    return actual.toString() === expected.toString();
  }

  return actual === expected;
}

function matchesFilter(doc, filter) {
  if (!filter) {
    return true;
  }

  return Object.entries(filter).every(([key, value]) => compareValues(doc[key], value));
}

function createLeanQuery(items) {
  const working = [...items];
  return {
    sort(sortDefinition) {
      const [[field, direction]] = Object.entries(sortDefinition);
      working.sort((left, right) => {
        const leftValue = left[field] instanceof Date ? left[field].getTime() : new Date(left[field] || 0).getTime();
        const rightValue = right[field] instanceof Date ? right[field].getTime() : new Date(right[field] || 0).getTime();
        if (leftValue === rightValue) {
          return 0;
        }
        return leftValue > rightValue ? direction : -direction;
      });
      return this;
    },
    lean: async () => cloneArray(working)
  };
}

function createSingleQuery(item) {
  return {
    lean: async () => (item ? toPlain(item) : null),
    then: (resolve, reject) => Promise.resolve(item).then(resolve, reject),
    catch: (reject) => Promise.resolve(item).catch(reject)
  };
}

function installMocks() {
  OrgSettings.findOne = (filter) => createSingleQuery(state.settings.find((entry) => matchesFilter(entry, filter)) || null);

  NotificationLog.find = (filter) => createLeanQuery(state.notifications.filter((entry) => matchesFilter(entry, filter)));
  NotificationLog.updateOne = async (filter, update) => {
    const entry = state.notifications.find((item) => matchesFilter(item, filter));
    if (entry && update.$set) {
      Object.assign(entry, update.$set);
      entry.updatedAt = new Date();
    }
    return { acknowledged: true, modifiedCount: entry ? 1 : 0 };
  };
  NotificationLog.deleteMany = async (filter) => {
    const before = state.notifications.length;
    const remaining = state.notifications.filter((entry) => !matchesFilter(entry, filter));
    state.notifications.length = 0;
    state.notifications.push(...remaining);
    return { deletedCount: before - remaining.length };
  };
  NotificationLog.prototype.save = async function saveNotification() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();
    const index = state.notifications.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.notifications.push(this);
    } else {
      state.notifications[index] = this;
    }
    return this;
  };

  MonthlySubmission.find = (filter) => createLeanQuery(state.submissions.filter((entry) => matchesFilter(entry, filter)));
  MonthlySubmission.findOne = (filter) => createSingleQuery(state.submissions.find((entry) => matchesFilter(entry, filter)) || null);
  MonthlySubmission.findById = async (id) => state.submissions.find((entry) => entry._id.toString() === id.toString()) || null;
  MonthlySubmission.prototype.save = async function saveSubmission() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();
    const index = state.submissions.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.submissions.push(this);
    } else {
      state.submissions[index] = this;
    }
    return this;
  };

  Document.find = (filter) => createLeanQuery(state.documents.filter((entry) => matchesFilter(entry, filter)));
  Document.findById = async (id) => state.documents.find((entry) => entry._id.toString() === id.toString()) || null;
  Document.prototype.save = async function saveDocument() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();
    const index = state.documents.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.documents.push(this);
    } else {
      state.documents[index] = this;
    }
    return this;
  };

  Deficiency.find = (filter) => createLeanQuery(state.deficiencies.filter((entry) => matchesFilter(entry, filter)));
  Deficiency.findById = async (id) => state.deficiencies.find((entry) => entry._id.toString() === id.toString()) || null;
  Deficiency.prototype.save = async function saveDeficiency() {
    if (!this.createdAt) {
      this.createdAt = new Date();
    }
    this.updatedAt = new Date();
    const index = state.deficiencies.findIndex((entry) => entry._id.toString() === this._id.toString());
    if (index === -1) {
      state.deficiencies.push(this);
    } else {
      state.deficiencies[index] = this;
    }
    return this;
  };

  Vendor.find = (filter) => createLeanQuery(state.vendors.filter((entry) => matchesFilter(entry, filter)));
  Vendor.findOne = (filter) => createSingleQuery(state.vendors.find((entry) => matchesFilter(entry, filter)) || null);

  User.find = (filter) => createLeanQuery(state.users.filter((entry) => matchesFilter(entry, filter)));
  User.findOne = (filter) => createSingleQuery(state.users.find((entry) => matchesFilter(entry, filter)) || null);

  AuditLog.create = async (payload) => {
    state.auditLogs.push(payload);
    return payload;
  };
}

function restoreMocks() {
  OrgSettings.findOne = originalMethods.settingsFindOne;
  NotificationLog.find = originalMethods.notificationFind;
  NotificationLog.updateOne = originalMethods.notificationUpdateOne;
  NotificationLog.deleteMany = originalMethods.notificationDeleteMany;
  NotificationLog.prototype.save = originalMethods.notificationSave;
  MonthlySubmission.find = originalMethods.submissionFind;
  MonthlySubmission.findOne = originalMethods.submissionFindOne;
  MonthlySubmission.findById = originalMethods.submissionFindById;
  MonthlySubmission.prototype.save = originalMethods.submissionSave;
  Document.find = originalMethods.documentFind;
  Document.findById = originalMethods.documentFindById;
  Document.prototype.save = originalMethods.documentSave;
  Deficiency.find = originalMethods.deficiencyFind;
  Deficiency.findById = originalMethods.deficiencyFindById;
  Deficiency.prototype.save = originalMethods.deficiencySave;
  Vendor.find = originalMethods.vendorFind;
  Vendor.findOne = originalMethods.vendorFindOne;
  User.find = originalMethods.userFind;
  User.findOne = originalMethods.userFindOne;
  AuditLog.create = originalMethods.auditCreate;
}

function resetState() {
  state.settings.length = 0;
  state.notifications.length = 0;
  state.submissions.length = 0;
  state.documents.length = 0;
  state.deficiencies.length = 0;
  state.vendors.length = 0;
  state.users.length = 0;
  state.auditLogs.length = 0;
  emailService.resetEmailAdapter();
}

function createOrg(name = "Org") {
  return new Organisation({ name });
}

function createSettingsRecord(overrides = {}) {
  const org = overrides.org || createOrg("Org");
  const settings = new OrgSettings({
    orgId: overrides.orgId || org._id,
    monthlyComplianceDueDay: overrides.monthlyComplianceDueDay || 15,
    proofReminderDaysBeforeDue: overrides.proofReminderDaysBeforeDue || 7,
    documentExpiryAlertThresholdDays: overrides.documentExpiryAlertThresholdDays || 30,
    autoGenerateSubmissions: overrides.autoGenerateSubmissions ?? true,
    defaultComplianceItems: overrides.defaultComplianceItems || ["EPF", "ESIC"],
    deficiencyAutoEscalateAfterDays: overrides.deficiencyAutoEscalateAfterDays || 14,
    timezone: overrides.timezone || "Asia/Kolkata",
    notificationLogRetentionDays: overrides.notificationLogRetentionDays || 90
  });
  state.settings.push(settings);
  return settings;
}

function createVendorRecord(overrides = {}) {
  const org = overrides.org || createOrg("Vendor Org");
  const vendor = new Vendor({
    orgId: overrides.orgId || org._id,
    vendorName: overrides.vendorName || "Vendor A",
    legalName: "Vendor A Pvt Ltd",
    vendorType: "Security",
    status: overrides.status || "Active",
    complianceOwner: overrides.complianceOwner || null,
    departmentOwner: overrides.departmentOwner || null,
    applicableCompliances: overrides.applicableCompliances || {
      epf: true,
      esic: true,
      pt: false,
      lwf: false,
      clra: false,
      posh: false
    },
    riskScore: 0,
    riskLevel: "Low",
    manualCriticality: "None"
  });
  vendor.createdAt = new Date();
  vendor.updatedAt = new Date();
  state.vendors.push(vendor);
  return vendor;
}

function createUserRecord(overrides = {}) {
  const org = overrides.org || createOrg("User Org");
  const user = new User({
    name: overrides.name || "User",
    email: overrides.email || `${new mongoose.Types.ObjectId()}@example.com`,
    passwordHash: "hashed",
    role: overrides.role || "vendor_contact",
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId || null,
    isActive: overrides.isActive ?? true
  });
  state.users.push(user);
  return user;
}

function createSubmissionRecord(overrides = {}) {
  const org = overrides.org || createOrg("Sub Org");
  const submission = new MonthlySubmission({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month || "2026-05",
    dueDate: overrides.dueDate || new Date(),
    overallStatus: overrides.overallStatus || "Pending",
    items: overrides.items || [
      {
        itemKey: "EPF",
        itemLabel: "EPF",
        applicable: true,
        status: "Pending",
        reviewStatus: "Pending",
        naApprovalStatus: "Pending"
      }
    ],
    declaration: overrides.declaration || {
      status: "Pending",
      documentId: null,
      snapshot: null
    }
  });
  submission.createdAt = overrides.createdAt || new Date();
  submission.updatedAt = overrides.updatedAt || new Date();
  state.submissions.push(submission);
  return submission;
}

function createDocumentRecord(overrides = {}) {
  const org = overrides.org || createOrg("Doc Org");
  const document = new Document({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    documentType: overrides.documentType || "Licence",
    documentSubType: overrides.documentSubType || "LabourLicence",
    month: overrides.month ?? null,
    fileName: overrides.fileName || "doc.pdf",
    s3Key: overrides.s3Key || "hidden/key",
    s3QuarantineKey: overrides.s3QuarantineKey || "hidden/quarantine",
    mimeType: overrides.mimeType || "application/pdf",
    fileSizeBytes: overrides.fileSizeBytes || 100,
    uploadedBy: overrides.uploadedBy || new mongoose.Types.ObjectId(),
    scanStatus: overrides.scanStatus || "Clean",
    expiryDate: overrides.expiryDate || null,
    expiryAlertSent: overrides.expiryAlertSent ?? false,
    reviewStatus: "Pending",
    versionNumber: 1,
    isCurrentVersion: overrides.isCurrentVersion ?? true,
    isDeleted: overrides.isDeleted ?? false
  });
  document.createdAt = overrides.createdAt || new Date();
  document.updatedAt = overrides.updatedAt || new Date();
  state.documents.push(document);
  return document;
}

function createDeficiencyRecord(overrides = {}) {
  const org = overrides.org || createOrg("Def Org");
  const deficiency = new Deficiency({
    orgId: overrides.orgId || org._id,
    vendorId: overrides.vendorId,
    month: overrides.month || "2026-05",
    deficiencyType: overrides.deficiencyType || "Other",
    complianceItem: overrides.complianceItem || "EPF",
    description: overrides.description || "Description",
    severity: overrides.severity || "Medium",
    status: overrides.status || "Open",
    assignedTo: overrides.assignedTo || null,
    timeline: overrides.timeline || []
  });
  deficiency.createdAt = overrides.createdAt || new Date();
  deficiency.updatedAt = overrides.updatedAt || new Date();
  state.deficiencies.push(deficiency);
  return deficiency;
}

function createNotificationRecord(overrides = {}) {
  const org = overrides.org || createOrg("Log Org");
  const log = new NotificationLog({
    orgId: overrides.orgId || org._id,
    recipientUserId: overrides.recipientUserId || null,
    recipientEmail: overrides.recipientEmail || "user@example.com",
    notificationType: overrides.notificationType || notificationService.NOTIFICATION_TYPES.SUBMISSION_REMINDER,
    entityType: overrides.entityType || "MonthlySubmission",
    entityId: overrides.entityId || new mongoose.Types.ObjectId(),
    status: overrides.status || "Failed",
    attemptCount: overrides.attemptCount ?? 1,
    lastAttemptAt: overrides.lastAttemptAt || new Date(),
    error: overrides.error || "send failed",
    sentAt: overrides.sentAt || null,
    context: overrides.context || null
  });
  log.createdAt = overrides.createdAt || new Date();
  log.updatedAt = overrides.updatedAt || new Date();
  state.notifications.push(log);
  return log;
}

async function runTest(name, fn) {
  try {
    resetState();
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

async function testSubmissionReminderCreatesNotificationLogAndSent() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  createUserRecord({ orgId: org._id, vendorId: vendor._id, role: "vendor_contact", email: "vendor@example.com" });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05" });

  await notificationService.sendSubmissionReminder(submission._id);

  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].status, "Sent");
  assert.ok(state.notifications[0].sentAt);
}

async function testFailedNotificationSetsFailedWithoutCrashing() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  createUserRecord({ orgId: org._id, vendorId: vendor._id, role: "vendor_contact", email: "vendor@example.com" });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });
  emailService.setMockEmailFailurePredicate(() => true);

  const result = await notificationService.sendSubmissionReminder(submission._id);

  assert.equal(result.failureCount, 1);
  assert.equal(state.notifications[0].status, "Failed");
  assert.match(state.notifications[0].error, /failed/i);
}

async function testRetryJobRetriesFailedButNotSentNotifications() {
  const org = createOrg("Org A");
  const vendor = createVendorRecord({ orgId: org._id });
  const user = createUserRecord({ orgId: org._id, vendorId: vendor._id, role: "vendor_contact", email: "vendor@example.com" });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });
  createNotificationRecord({
    orgId: org._id,
    recipientUserId: user._id,
    recipientEmail: user.email,
    notificationType: notificationService.NOTIFICATION_TYPES.SUBMISSION_REMINDER,
    entityType: "MonthlySubmission",
    entityId: submission._id,
    status: "Failed",
    attemptCount: 1
  });
  createNotificationRecord({
    orgId: org._id,
    recipientUserId: user._id,
    recipientEmail: user.email,
    notificationType: notificationService.NOTIFICATION_TYPES.OVERDUE_SUBMISSION_ALERT,
    entityType: "MonthlySubmission",
    entityId: submission._id,
    status: "Sent",
    attemptCount: 1,
    sentAt: new Date()
  });

  const result = await scheduledJobService.runNotificationRetryJob(org._id.toString());

  assert.equal(result.retriedCount, 1);
  const failedEntry = state.notifications.find((entry) => entry.notificationType === notificationService.NOTIFICATION_TYPES.SUBMISSION_REMINDER);
  const sentEntry = state.notifications.find((entry) => entry.notificationType === notificationService.NOTIFICATION_TYPES.OVERDUE_SUBMISSION_ALERT);
  assert.equal(failedEntry.attemptCount, 2);
  assert.equal(sentEntry.attemptCount, 1);
}

async function testMonthlyGenerationNoDuplicatesAndReminderUsesSettings() {
  const org = createOrg("Org A");
  createSettingsRecord({ orgId: org._id, proofReminderDaysBeforeDue: 3, monthlyComplianceDueDay: 10 });
  const vendor = createVendorRecord({ orgId: org._id, status: "Active" });
  createUserRecord({ orgId: org._id, vendorId: vendor._id, role: "vendor_contact", email: "vendor@example.com" });
  createSubmissionRecord({ orgId: org._id, vendorId: vendor._id, month: "2026-05", dueDate: new Date("2026-05-10T00:00:00.000Z") });

  const generation = await scheduledJobService.runMonthlySubmissionGeneration(org._id.toString(), "2026-05");
  const reminders = await scheduledJobService.runSubmissionReminderJob(org._id.toString(), new Date("2026-05-07T00:00:00.000Z"));

  assert.equal(generation.createdCount, 0);
  assert.equal(reminders.sentCount, 1);
}

async function testOverdueJobAndOrgScoping() {
  const orgA = createOrg("Org A");
  const orgB = createOrg("Org B");
  createSettingsRecord({ orgId: orgA._id, timezone: "Asia/Kolkata" });
  createSettingsRecord({ orgId: orgB._id, timezone: "Asia/Kolkata" });
  const vendorA = createVendorRecord({ orgId: orgA._id });
  const vendorB = createVendorRecord({ orgId: orgB._id });
  createUserRecord({ orgId: orgA._id, vendorId: vendorA._id, role: "vendor_contact", email: "a@example.com" });
  createUserRecord({ orgId: orgB._id, vendorId: vendorB._id, role: "vendor_contact", email: "b@example.com" });
  const subA = createSubmissionRecord({ orgId: orgA._id, vendorId: vendorA._id, dueDate: new Date("2026-05-01T00:00:00.000Z"), overallStatus: "Pending" });
  const subB = createSubmissionRecord({ orgId: orgB._id, vendorId: vendorB._id, dueDate: new Date("2026-05-01T00:00:00.000Z"), overallStatus: "Pending" });

  const result = await scheduledJobService.runOverdueSubmissionJob(orgA._id.toString(), new Date("2026-05-05T00:00:00.000Z"));

  assert.equal(result.overdueCount, 1);
  assert.equal(subA.overallStatus, "Overdue");
  assert.equal(subB.overallStatus, "Pending");
}

async function testExpiryAlertJobAndPrivacy() {
  const org = createOrg("Org A");
  createSettingsRecord({ orgId: org._id, documentExpiryAlertThresholdDays: 30 });
  const owner = createUserRecord({ orgId: org._id, role: "compliance_officer", email: "owner@example.com" });
  const vendor = createVendorRecord({ orgId: org._id, complianceOwner: owner._id });
  const doc1 = createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    expiryDate: new Date("2026-05-20T00:00:00.000Z"),
    scanStatus: "Clean",
    s3Key: "private/key",
    s3QuarantineKey: "quarantine/key",
    expiryAlertSent: false
  });
  createDocumentRecord({
    orgId: org._id,
    vendorId: vendor._id,
    expiryDate: new Date("2026-07-20T00:00:00.000Z"),
    expiryAlertSent: false
  });

  const result = await scheduledJobService.runDocumentExpiryAlertJob(org._id.toString(), new Date("2026-05-01T00:00:00.000Z"));

  assert.equal(result.sentCount, 1);
  assert.equal(doc1.expiryAlertSent, true);
  assert.equal(JSON.stringify(state.notifications[0].context).includes("s3Key"), false);
  assert.equal(JSON.stringify(emailService.getMockSentEmails()[0]).includes("private/key"), false);
}

async function testDeficiencyEscalationAndTimeline() {
  const org = createOrg("Org A");
  createSettingsRecord({ orgId: org._id, deficiencyAutoEscalateAfterDays: 7 });
  const vendor = createVendorRecord({ orgId: org._id });
  const assignee = createUserRecord({ orgId: org._id, role: "compliance_officer", email: "assignee@example.com" });
  const deficiency = createDeficiencyRecord({
    orgId: org._id,
    vendorId: vendor._id,
    status: "Open",
    assignedTo: assignee._id,
    updatedAt: new Date("2026-05-01T00:00:00.000Z")
  });

  const result = await scheduledJobService.runDeficiencyEscalationJob(org._id.toString(), new Date("2026-05-10T00:00:00.000Z"));

  assert.equal(result.escalatedCount, 1);
  assert.equal(deficiency.status, "Escalated");
  assert.equal(deficiency.timeline.at(-1).action, "Escalated");
}

async function testRetentionAndNoDuplicateSuccessfulNotifications() {
  const org = createOrg("Org A");
  createSettingsRecord({ orgId: org._id, notificationLogRetentionDays: 30 });
  const vendor = createVendorRecord({ orgId: org._id });
  const user = createUserRecord({ orgId: org._id, vendorId: vendor._id, role: "vendor_contact", email: "vendor@example.com" });
  const submission = createSubmissionRecord({ orgId: org._id, vendorId: vendor._id });
  createNotificationRecord({
    orgId: org._id,
    recipientUserId: user._id,
    recipientEmail: user.email,
    notificationType: notificationService.NOTIFICATION_TYPES.SUBMISSION_REMINDER,
    entityType: "MonthlySubmission",
    entityId: submission._id,
    status: "Sent",
    sentAt: new Date(),
    createdAt: new Date("2026-05-01T00:00:00.000Z"),
    updatedAt: new Date("2026-05-01T00:00:00.000Z")
  });
  createNotificationRecord({
    orgId: org._id,
    recipientEmail: "old@example.com",
    status: "Failed",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z")
  });

  const sendResult = await notificationService.sendSubmissionReminder(submission._id);
  const retention = await scheduledJobService.runNotificationLogRetentionJob(org._id.toString());

  assert.equal(sendResult.skippedCount, 1);
  assert.equal(retention.deletedCount, 1);
}

async function testSensitivePayloadsAndAuditLogs() {
  const org = createOrg("Org A");
  createSettingsRecord({ orgId: org._id });
  const owner = createUserRecord({ orgId: org._id, role: "compliance_officer", email: "owner@example.com" });
  const vendor = createVendorRecord({ orgId: org._id, complianceOwner: owner._id });
  const submission = createSubmissionRecord({
    orgId: org._id,
    vendorId: vendor._id,
    items: [
      {
        itemKey: "EPF",
        itemLabel: "EPF",
        applicable: true,
        status: "Rejected",
        reviewStatus: "Rejected",
        rejectionReason: "Contains PAN ABCDE1234F",
        naApprovalStatus: "Pending"
      },
      {
        itemKey: "ESIC",
        itemLabel: "ESIC",
        applicable: true,
        status: "NA",
        naApprovalStatus: "Pending"
      }
    ]
  });

  await notificationService.sendProofRejectedAlert(submission._id, "EPF");
  await notificationService.sendNaPendingAlert(submission._id, "ESIC");
  await scheduledJobService.runNotificationRetryJob(org._id.toString());

  const notificationText = emailService.getMockSentEmails().map((entry) => entry.text).join(" ");
  const serializedLogs = JSON.stringify(state.notifications);
  assert.equal(/ABCDE1234F/.test(notificationText), false);
  assert.equal(/s3Key/i.test(serializedLogs), false);
  assert.equal(state.auditLogs.some((entry) => entry.action === "NOTIFICATION_RETRY_JOB_RUN"), true);
}

async function testNoWorkerFileCreated() {
  const workerModelPath = path.join(__dirname, "..", "server", "models", "Worker.js");
  const workerRoutePath = path.join(__dirname, "..", "server", "routes", "workerRoutes.js");

  assert.equal(fs.existsSync(workerModelPath), false);
  assert.equal(fs.existsSync(workerRoutePath), false);
}

async function main() {
  installMocks();

  await runTest("submission reminder creates NotificationLog and sentAt", testSubmissionReminderCreatesNotificationLogAndSent);
  await runTest("failed notification sets Failed and error without crashing", testFailedNotificationSetsFailedWithoutCrashing);
  await runTest("retry job retries failed but not sent notifications", testRetryJobRetriesFailedButNotSentNotifications);
  await runTest("monthly generation avoids duplicates and reminder uses settings", testMonthlyGenerationNoDuplicatesAndReminderUsesSettings);
  await runTest("overdue job marks overdue submissions and is org scoped", testOverdueJobAndOrgScoping);
  await runTest("expiry alert job sends within threshold and avoids storage keys", testExpiryAlertJobAndPrivacy);
  await runTest("deficiency escalation job escalates and appends timeline", testDeficiencyEscalationAndTimeline);
  await runTest("retention removes old logs and duplicate sent notifications are skipped", testRetentionAndNoDuplicateSuccessfulNotifications);
  await runTest("notification payloads remain minimal and audit logs are created", testSensitivePayloadsAndAuditLogs);
  await runTest("no Worker route/model/file exists", testNoWorkerFileCreated);

  restoreMocks();

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

main();
