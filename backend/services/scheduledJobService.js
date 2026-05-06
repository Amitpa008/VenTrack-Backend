const mongoose = require("mongoose");
const {
  OrgSettings,
  NotificationLog,
  MonthlySubmission,
  Document,
  Deficiency,
  Vendor
} = require("../models");
const { createSystemAuditLog } = require("./auditService");
const {
  sendSubmissionReminder,
  sendOverdueSubmissionAlert,
  sendExpiryAlert,
  sendDeficiencyAssignedAlert,
  sendProofRejectedAlert,
  sendNaPendingAlert,
  MAX_NOTIFICATION_ATTEMPTS,
  NOTIFICATION_TYPES
} = require("./notificationService");

const ITEM_KEY_TO_VENDOR_FLAG = {
  EPF: "epf",
  ESIC: "esic",
  PT: "pt",
  LWF: "lwf",
  CLRA: "clra",
  POSH: "posh"
};

function ensureOrgId(orgId) {
  if (!mongoose.Types.ObjectId.isValid(orgId)) {
    throw new Error("orgId must be a valid ObjectId");
  }
}

function asDate(value) {
  return value instanceof Date ? value : new Date(value);
}

function toDateKey(date, timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const parts = formatter.formatToParts(asDate(date));
  const year = parts.find((part) => part.type === "year").value;
  const month = parts.find((part) => part.type === "month").value;
  const day = parts.find((part) => part.type === "day").value;
  return `${year}-${month}-${day}`;
}

function monthStringForTimezone(timezone, now = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit"
  });
  const parts = formatter.formatToParts(now);
  const year = parts.find((part) => part.type === "year").value;
  const month = parts.find((part) => part.type === "month").value;
  return `${year}-${month}`;
}

function dueDateForMonth(month, dueDay, timezone) {
  const [year, monthNumber] = month.split("-").map(Number);
  const localDate = new Date(Date.UTC(year, monthNumber - 1, dueDay, 0, 0, 0));
  const localized = new Date(localDate.toLocaleString("en-US", { timeZone: timezone }));
  const utcOffsetMs = localDate.getTime() - localized.getTime();
  return new Date(localDate.getTime() + utcOffsetMs);
}

function deriveSubmissionItems(vendor, settings) {
  const defaults = settings.defaultComplianceItems || ["EPF", "ESIC"];

  return defaults
    .filter((itemKey) => {
      const vendorFlag = ITEM_KEY_TO_VENDOR_FLAG[itemKey];
      return vendorFlag && vendor.applicableCompliances?.[vendorFlag] === true;
    })
    .map((itemKey) => ({
      itemKey,
      itemLabel: itemKey,
      applicable: true,
      status: "Pending",
      reviewStatus: "Pending",
      naApprovalStatus: "Pending"
    }));
}

async function loadOrgSettings(orgId) {
  const settings = await OrgSettings.findOne({ orgId }).lean();
  return settings || {
    orgId,
    monthlyComplianceDueDay: 15,
    proofReminderDaysBeforeDue: 7,
    documentExpiryAlertThresholdDays: 30,
    autoGenerateSubmissions: true,
    defaultComplianceItems: ["EPF", "ESIC"],
    deficiencyAutoEscalateAfterDays: 14,
    timezone: "Asia/Kolkata",
    notificationLogRetentionDays: 90
  };
}

async function runMonthlySubmissionGeneration(orgId, targetMonth) {
  ensureOrgId(orgId);
  const settings = await loadOrgSettings(orgId);
  if (settings.autoGenerateSubmissions === false) {
    return { month: targetMonth || null, createdCount: 0, skippedCount: 0 };
  }

  const month = targetMonth || monthStringForTimezone(settings.timezone, new Date());
  const vendors = await Vendor.find({ orgId, status: "Active" }).lean();
  let createdCount = 0;
  let skippedCount = 0;

  for (const vendor of vendors) {
    const existing = await MonthlySubmission.findOne({ orgId, vendorId: vendor._id, month });
    if (existing) {
      skippedCount += 1;
      continue;
    }

    const submission = new MonthlySubmission({
      orgId,
      vendorId: vendor._id,
      month,
      dueDate: dueDateForMonth(month, settings.monthlyComplianceDueDay, settings.timezone),
      overallStatus: "Pending",
      items: deriveSubmissionItems(vendor, settings),
      declaration: {
        status: "Pending",
        documentId: null,
        snapshot: null
      }
    });

    await submission.save();
    createdCount += 1;
  }

  await createSystemAuditLog({
    orgId,
    action: "MONTHLY_SUBMISSIONS_GENERATED_JOB",
    entityType: "Organisation",
    entityId: orgId,
    after: { month, createdCount, skippedCount }
  });

  return { month, createdCount, skippedCount };
}

async function runSubmissionReminderJob(orgId, today) {
  ensureOrgId(orgId);
  const settings = await loadOrgSettings(orgId);
  const todayKey = toDateKey(today, settings.timezone);
  const submissions = await MonthlySubmission.find({
    orgId,
    overallStatus: { $in: ["Pending", "In Progress", "Submitted"] }
  }).lean();

  let sentCount = 0;
  for (const submission of submissions) {
    if (!submission.dueDate) {
      continue;
    }

    const reminderDate = new Date(asDate(submission.dueDate).getTime() - settings.proofReminderDaysBeforeDue * 24 * 60 * 60 * 1000);
    if (toDateKey(reminderDate, settings.timezone) !== todayKey) {
      continue;
    }

    const result = await sendSubmissionReminder(submission._id);
    if (result.successCount > 0) {
      sentCount += result.successCount;
    }
  }

  await createSystemAuditLog({
    orgId,
    action: "SUBMISSION_REMINDER_JOB_RUN",
    entityType: "Organisation",
    entityId: orgId,
    after: { today: todayKey, sentCount }
  });

  return { sentCount };
}

async function runOverdueSubmissionJob(orgId, today) {
  ensureOrgId(orgId);
  const settings = await loadOrgSettings(orgId);
  const todayKey = toDateKey(today, settings.timezone);
  const submissions = await MonthlySubmission.find({
    orgId,
    overallStatus: { $in: ["Pending", "In Progress", "Submitted"] }
  }).lean();

  let overdueCount = 0;
  let alertCount = 0;

  for (const submission of submissions) {
    if (!submission.dueDate) {
      continue;
    }

    const dueKey = toDateKey(submission.dueDate, settings.timezone);
    if (dueKey >= todayKey) {
      continue;
    }

    if (submission.overallStatus !== "Overdue") {
      const liveSubmission = await MonthlySubmission.findById(submission._id);
      if (!liveSubmission) {
        continue;
      }

      liveSubmission.overallStatus = "Overdue";
      await liveSubmission.save();
      overdueCount += 1;
    }

    const result = await sendOverdueSubmissionAlert(submission._id);
    alertCount += result.successCount;
  }

  await createSystemAuditLog({
    orgId,
    action: "OVERDUE_SUBMISSION_JOB_RUN",
    entityType: "Organisation",
    entityId: orgId,
    after: { today: todayKey, overdueCount, alertCount }
  });

  return { overdueCount, alertCount };
}

async function runDocumentExpiryAlertJob(orgId, today) {
  ensureOrgId(orgId);
  const settings = await loadOrgSettings(orgId);
  const todayDate = asDate(today);
  const thresholdDate = new Date(todayDate.getTime() + settings.documentExpiryAlertThresholdDays * 24 * 60 * 60 * 1000);
  const documents = await Document.find({
    orgId,
    isDeleted: false,
    isCurrentVersion: true,
    expiryAlertSent: false
  }).lean();

  let sentCount = 0;
  for (const document of documents) {
    if (!document.expiryDate) {
      continue;
    }

    const expiryDate = asDate(document.expiryDate);
    if (expiryDate.getTime() < todayDate.getTime() || expiryDate.getTime() > thresholdDate.getTime()) {
      continue;
    }

    const result = await sendExpiryAlert(document._id);
    if (result.successCount > 0) {
      const liveDocument = await Document.findById(document._id);
      if (liveDocument) {
        liveDocument.expiryAlertSent = true;
        await liveDocument.save();
      }
      sentCount += result.successCount;
    }
  }

  await createSystemAuditLog({
    orgId,
    action: "DOCUMENT_EXPIRY_ALERT_JOB_RUN",
    entityType: "Organisation",
    entityId: orgId,
    after: { sentCount, thresholdDays: settings.documentExpiryAlertThresholdDays }
  });

  return { sentCount };
}

async function runDeficiencyEscalationJob(orgId, today) {
  ensureOrgId(orgId);
  const settings = await loadOrgSettings(orgId);
  const thresholdDate = new Date(asDate(today).getTime() - settings.deficiencyAutoEscalateAfterDays * 24 * 60 * 60 * 1000);
  const deficiencies = await Deficiency.find({
    orgId,
    status: { $in: ["Open", "Assigned"] }
  }).lean();

  let escalatedCount = 0;
  for (const deficiency of deficiencies) {
    const referenceDate = deficiency.updatedAt || deficiency.createdAt;
    if (!referenceDate || asDate(referenceDate).getTime() > thresholdDate.getTime()) {
      continue;
    }

    const liveDeficiency = await Deficiency.findById(deficiency._id);
    if (!liveDeficiency) {
      continue;
    }

    liveDeficiency.status = "Escalated";
    liveDeficiency.timeline.push({
      actorId: null,
      actorRole: "system",
      action: "Escalated",
      comment: "Escalated by scheduled job",
      newStatus: "Escalated",
      createdAt: new Date()
    });
    await liveDeficiency.save();
    escalatedCount += 1;

    if (liveDeficiency.assignedTo) {
      await sendDeficiencyAssignedAlert(liveDeficiency._id);
    }
  }

  await createSystemAuditLog({
    orgId,
    action: "DEFICIENCY_ESCALATION_JOB_RUN",
    entityType: "Organisation",
    entityId: orgId,
    after: { escalatedCount, thresholdDays: settings.deficiencyAutoEscalateAfterDays }
  });

  return { escalatedCount };
}

async function runNotificationRetryJob(orgId) {
  ensureOrgId(orgId);
  const failedLogs = await NotificationLog.find({
    orgId,
    status: { $in: ["Failed", "Retried"] }
  }).lean();

  const retryables = failedLogs
    .filter((entry) => (entry.attemptCount || 0) < MAX_NOTIFICATION_ATTEMPTS)
    .sort((left, right) => new Date(left.lastAttemptAt || 0) - new Date(right.lastAttemptAt || 0));

  let retriedCount = 0;
  const handlers = {
    [NOTIFICATION_TYPES.SUBMISSION_REMINDER]: (entry) => sendSubmissionReminder(entry.entityId),
    [NOTIFICATION_TYPES.OVERDUE_SUBMISSION_ALERT]: (entry) => sendOverdueSubmissionAlert(entry.entityId),
    [NOTIFICATION_TYPES.PROOF_REJECTED_ALERT]: (entry) => sendProofRejectedAlert(entry.entityId, entry.context?.itemKey),
    [NOTIFICATION_TYPES.DEFICIENCY_ASSIGNED_ALERT]: (entry) => sendDeficiencyAssignedAlert(entry.entityId),
    [NOTIFICATION_TYPES.DOCUMENT_EXPIRY_ALERT]: (entry) => sendExpiryAlert(entry.entityId),
    [NOTIFICATION_TYPES.NA_PENDING_ALERT]: (entry) => sendNaPendingAlert(entry.entityId, entry.context?.itemKey)
  };

  for (const entry of retryables) {
    const handler = handlers[entry.notificationType];
    if (!handler) {
      continue;
    }

    const result = await handler(entry);
    if (result.successCount > 0 || result.failureCount > 0) {
      retriedCount += 1;
    }
  }

  await createSystemAuditLog({
    orgId,
    action: "NOTIFICATION_RETRY_JOB_RUN",
    entityType: "Organisation",
    entityId: orgId,
    after: { retriedCount }
  });

  return { retriedCount };
}

async function runNotificationLogRetentionJob(orgId) {
  ensureOrgId(orgId);
  const settings = await loadOrgSettings(orgId);
  const cutoff = new Date(Date.now() - settings.notificationLogRetentionDays * 24 * 60 * 60 * 1000);
  const result = await NotificationLog.deleteMany({
    orgId,
    createdAt: { $lt: cutoff }
  });

  const deletedCount = result?.deletedCount || 0;
  await createSystemAuditLog({
    orgId,
    action: "NOTIFICATION_RETENTION_JOB_RUN",
    entityType: "Organisation",
    entityId: orgId,
    after: { deletedCount, retentionDays: settings.notificationLogRetentionDays }
  });

  return { deletedCount };
}

module.exports = {
  runMonthlySubmissionGeneration,
  runSubmissionReminderJob,
  runOverdueSubmissionJob,
  runDocumentExpiryAlertJob,
  runDeficiencyEscalationJob,
  runNotificationRetryJob,
  runNotificationLogRetentionJob
};
