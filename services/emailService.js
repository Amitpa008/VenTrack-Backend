const sentMessages = [];

function createMockAdapter() {
  let failurePredicate = null;

  return {
    async send({ to, subject, text }) {
      if (failurePredicate && failurePredicate({ to, subject, text })) {
        const error = new Error("Mock email send failed");
        error.code = "MOCK_EMAIL_FAILURE";
        throw error;
      }

      const message = {
        to,
        subject,
        text,
        sentAt: new Date()
      };
      sentMessages.push(message);
      return {
        messageId: `mock-${sentMessages.length}`,
        accepted: [to],
        rejected: []
      };
    },
    setFailurePredicate(predicate) {
      failurePredicate = typeof predicate === "function" ? predicate : null;
    },
    reset() {
      failurePredicate = null;
      sentMessages.length = 0;
    }
  };
}

const mockAdapter = createMockAdapter();
let activeAdapter = mockAdapter;

async function sendEmail(message) {
  return activeAdapter.send(message);
}

function setEmailAdapter(adapter) {
  activeAdapter = adapter || mockAdapter;
}

function resetEmailAdapter() {
  activeAdapter = mockAdapter;
  mockAdapter.reset();
}

function setMockEmailFailurePredicate(predicate) {
  mockAdapter.setFailurePredicate(predicate);
}

function getMockSentEmails() {
  return [...sentMessages];
}

module.exports = {
  sendEmail,
  setEmailAdapter,
  resetEmailAdapter,
  setMockEmailFailurePredicate,
  getMockSentEmails
};
