const {
  NotificationLog,
  MonthlySubmission,
  Document,
  Deficiency,
  Vendor,
  User
} = require("../models");
const { sendEmail } = require("./emailService");

const MAX_NOTIFICATION_ATTEMPTS = 3;
const SENSITIVE_KEY_PATTERN = /(password|token|secret|aadhaar|pan|bank|s3key|s3quarantinekey)/i;

const NOTIFICATION_TYPES = Object.freeze({
  SUBMISSION_REMINDER: "SUBMISSION_REMINDER",
  OVERDUE_SUBMISSION_ALERT: "OVERDUE_SUBMISSION_ALERT",
  PROOF_REJECTED_ALERT: "PROOF_REJECTED_ALERT",
  DEFICIENCY_ASSIGNED_ALERT: "DEFICIENCY_ASSIGNED_ALERT",
  DOCUMENT_EXPIRY_ALERT: "DOCUMENT_EXPIRY_ALERT",
  NA_PENDING_ALERT: "NA_PENDING_ALERT"
});

function sanitizeValue(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeValue(entry));
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value && typeof value === "object") {
    return Object.entries(value).reduce((result, [key, entryValue]) => {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        return result;
      }

      result[key] = sanitizeValue(entryValue);
      return result;
    }, {});
  }

  if (typeof value === "string" && SENSITIVE_KEY_PATTERN.test(value)) {
    return undefined;
  }

  return value;
}

function sanitizeContext(context) {
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    return null;
  }

  const sanitized = sanitizeValue(context);
  return Object.keys(sanitized || {}).length > 0 ? sanitized : null;
}

function contextMatches(left, right) {
  return JSON.stringify(left || null) === JSON.stringify(right || null);
}

async function findLogs(filter) {
  return NotificationLog.find(filter).lean();
}

async function findSentNotification(filter, context = null) {
  const rows = await findLogs({
    ...filter,
    status: "Sent"
  });

  return (
    rows.find((entry) => contextMatches(entry.context || null, context || null)) ||
    rows.find((entry) => entry.context == null) ||
    null
  );
}

async function findLatestNotificationAttempt(filter, context = null) {
  const rows = await findLogs(filter);
  const matching = rows.filter((entry) => contextMatches(entry.context || null, context || null));
  const fallback = rows.filter((entry) => entry.context == null);
  const candidates = matching.length > 0 ? matching : fallback;
  candidates.sort((left, right) => new Date(right.updatedAt || right.createdAt || 0) - new Date(left.updatedAt || left.createdAt || 0));
  return candidates[0] || null;
}

async function upsertNotificationAttempt({
  orgId,
  recipientUserId,
  recipientEmail,
  notificationType,
  entityType,
  entityId,
  context,
  error = null,
  sent = false
}) {
  const now = new Date();
  const sanitizedContext = sanitizeContext(context);
  const existing = await findLatestNotificationAttempt(
    {
      orgId,
      recipientEmail,
      notificationType,
      entityType,
      entityId
    },
    sanitizedContext
  );

  if (existing) {
    const update = {
      recipientUserId: recipientUserId || existing.recipientUserId || null,
      recipientEmail,
      lastAttemptAt: now,
      attemptCount: (existing.attemptCount || 0) + 1,
      context: sanitizedContext
    };

    if (sent) {
      update.status = "Sent";
      update.sentAt = now;
      update.error = null;
    } else {
      update.status = existing.attemptCount > 0 ? "Retried" : "Failed";
      update.error = error ? String(error).slice(0, 500) : "Unknown notification error";
    }

    await NotificationLog.updateOne({ _id: existing._id }, { $set: update });
    return { ...existing, ...update, _id: existing._id };
  }

  const log = new NotificationLog({
    orgId,
    recipientUserId: recipientUserId || null,
    recipientEmail,
    notificationType,
    entityType,
    entityId,
    status: sent ? "Sent" : "Failed",
    attemptCount: 1,
    lastAttemptAt: now,
    error: sent ? null : (error ? String(error).slice(0, 500) : "Unknown notification error"),
    sentAt: sent ? now : null,
    context: sanitizedContext
  });

  await log.save();
  return log;
}

function uniqueUsers(users) {
  const seen = new Set();
  return users.filter((user) => {
    if (!user || !user.email || !user.isActive) {
      return false;
    }

    const key = String(user._id);
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

async function getUsersForVendor(orgId, vendor) {
  const allUsers = await User.find({ orgId, isActive: true }).lean();
  return allUsers.filter((user) => {
    const isVendorContact = user.role === "vendor_contact" && user.vendorId && user.vendorId.toString() === vendor._id.toString();
    const isOwner =
      (vendor.complianceOwner && user._id.toString() === vendor.complianceOwner.toString()) ||
      (vendor.departmentOwner && user._id.toString() === vendor.departmentOwner.toString());

    return isVendorContact || isOwner;
  });
}

async function getNaReviewRecipients(orgId, vendor) {
  const allUsers = await User.find({ orgId, isActive: true }).lean();
  return allUsers.filter((user) => {
    if (vendor.complianceOwner && user._id.toString() === vendor.complianceOwner.toString()) {
      return true;
    }

    return ["admin", "super_admin", "compliance_officer"].includes(user.role);
  });
}

async function sendNotificationToRecipients({
  orgId,
  recipients,
  notificationType,
  entityType,
  entityId,
  subject,
  text,
  context = null
}) {
  const normalizedRecipients = uniqueUsers(recipients);
  const results = [];

  for (const recipient of normalizedRecipients) {
    const sentLog = await findSentNotification(
      {
        orgId,
        recipientEmail: recipient.email,
        notificationType,
        entityType,
        entityId
      },
      context
    );

    if (sentLog) {
      results.push({
        recipientEmail: recipient.email,
        skipped: true,
        reason: "AlreadySent"
      });
      continue;
    }

    try {
      await sendEmail({
        to: recipient.email,
        subject,
        text
      });

      await upsertNotificationAttempt({
        orgId,
        recipientUserId: recipient._id,
        recipientEmail: recipient.email,
        notificationType,
        entityType,
        entityId,
        context,
        sent: true
      });

      results.push({
        recipientEmail: recipient.email,
        success: true
      });
    } catch (error) {
      await upsertNotificationAttempt({
        orgId,
        recipientUserId: recipient._id,
        recipientEmail: recipient.email,
        notificationType,
        entityType,
        entityId,
        context,
        sent: false,
        error: error.message || "Notification send failed"
      });

      results.push({
        recipientEmail: recipient.email,
        success: false,
        error: error.message || "Notification send failed"
      });
    }
  }

  return {
    successCount: results.filter((entry) => entry.success).length,
    failureCount: results.filter((entry) => entry.success === false).length,
    skippedCount: results.filter((entry) => entry.skipped).length,
    results
  };
}

async function loadSubmissionWithVendor(submissionId) {
  const submission = await MonthlySubmission.findById(submissionId);
  if (!submission) {
    return null;
  }

  const vendor = await Vendor.findOne({ _id: submission.vendorId, orgId: submission.orgId });
  return vendor ? { submission, vendor } : null;
}

async function sendSubmissionReminder(submissionId) {
  const data = await loadSubmissionWithVendor(submissionId);
  if (!data) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  const { submission, vendor } = data;
  const recipients = await getUsersForVendor(submission.orgId, vendor);

  return sendNotificationToRecipients({
    orgId: submission.orgId,
    recipients,
    notificationType: NOTIFICATION_TYPES.SUBMISSION_REMINDER,
    entityType: "MonthlySubmission",
    entityId: submission._id,
    subject: `Submission reminder: ${vendor.vendorName} ${submission.month}`,
    text: `Monthly compliance proof for ${vendor.vendorName} for ${submission.month} is due on ${submission.dueDate ? new Date(submission.dueDate).toISOString().slice(0, 10) : "the configured due date"}.`,
    context: {
      month: submission.month
    }
  });
}

async function sendOverdueSubmissionAlert(submissionId) {
  const data = await loadSubmissionWithVendor(submissionId);
  if (!data) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  const { submission, vendor } = data;
  const recipients = await getUsersForVendor(submission.orgId, vendor);

  return sendNotificationToRecipients({
    orgId: submission.orgId,
    recipients,
    notificationType: NOTIFICATION_TYPES.OVERDUE_SUBMISSION_ALERT,
    entityType: "MonthlySubmission",
    entityId: submission._id,
    subject: `Overdue submission alert: ${vendor.vendorName} ${submission.month}`,
    text: `Monthly compliance submission for ${vendor.vendorName} for ${submission.month} is overdue.`,
    context: {
      month: submission.month
    }
  });
}

async function sendProofRejectedAlert(submissionId, itemKey) {
  const data = await loadSubmissionWithVendor(submissionId);
  if (!data) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  const { submission, vendor } = data;
  const recipients = await getUsersForVendor(submission.orgId, vendor);

  return sendNotificationToRecipients({
    orgId: submission.orgId,
    recipients,
    notificationType: NOTIFICATION_TYPES.PROOF_REJECTED_ALERT,
    entityType: "MonthlySubmission",
    entityId: submission._id,
    subject: `Proof rejected: ${vendor.vendorName} ${submission.month}`,
    text: `A compliance proof item (${itemKey}) for ${vendor.vendorName} for ${submission.month} was rejected and requires attention.`,
    context: {
      month: submission.month,
      itemKey
    }
  });
}

async function sendDeficiencyAssignedAlert(deficiencyId) {
  const deficiency = await Deficiency.findById(deficiencyId);
  if (!deficiency || !deficiency.assignedTo) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  const recipient = await User.findOne({
    _id: deficiency.assignedTo,
    orgId: deficiency.orgId,
    isActive: true
  }).lean();

  if (!recipient) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  return sendNotificationToRecipients({
    orgId: deficiency.orgId,
    recipients: [recipient],
    notificationType: NOTIFICATION_TYPES.DEFICIENCY_ASSIGNED_ALERT,
    entityType: "Deficiency",
    entityId: deficiency._id,
    subject: "Deficiency assigned",
    text: `A deficiency (${deficiency.deficiencyType}) has been assigned to you for follow-up.`,
    context: {
      deficiencyType: deficiency.deficiencyType,
      month: deficiency.month || null
    }
  });
}

async function sendExpiryAlert(documentId) {
  const document = await Document.findById(documentId);
  if (!document) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  const vendor = await Vendor.findOne({ _id: document.vendorId, orgId: document.orgId });
  if (!vendor) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  const recipients = await getUsersForVendor(document.orgId, vendor);
  return sendNotificationToRecipients({
    orgId: document.orgId,
    recipients,
    notificationType: NOTIFICATION_TYPES.DOCUMENT_EXPIRY_ALERT,
    entityType: "Document",
    entityId: document._id,
    subject: `Document expiry alert: ${vendor.vendorName}`,
    text: `${document.documentType} ${document.documentSubType} for ${vendor.vendorName} is expiring on ${document.expiryDate ? new Date(document.expiryDate).toISOString().slice(0, 10) : "the recorded expiry date"}.`,
    context: {
      documentType: document.documentType,
      documentSubType: document.documentSubType,
      month: document.month || null
    }
  });
}

async function sendNaPendingAlert(submissionId, itemKey) {
  const data = await loadSubmissionWithVendor(submissionId);
  if (!data) {
    return { successCount: 0, failureCount: 0, skippedCount: 0, results: [] };
  }

  const { submission, vendor } = data;
  const recipients = await getNaReviewRecipients(submission.orgId, vendor);

  return sendNotificationToRecipients({
    orgId: submission.orgId,
    recipients,
    notificationType: NOTIFICATION_TYPES.NA_PENDING_ALERT,
    entityType: "MonthlySubmission",
    entityId: submission._id,
    subject: `NA approval pending: ${vendor.vendorName} ${submission.month}`,
    text: `An NA request for ${itemKey} for ${vendor.vendorName} for ${submission.month} is pending review.`,
    context: {
      month: submission.month,
      itemKey
    }
  });
}

module.exports = {
  MAX_NOTIFICATION_ATTEMPTS,
  NOTIFICATION_TYPES,
  sanitizeContext,
  sendSubmissionReminder,
  sendOverdueSubmissionAlert,
  sendProofRejectedAlert,
  sendDeficiencyAssignedAlert,
  sendExpiryAlert,
  sendNaPendingAlert
};
