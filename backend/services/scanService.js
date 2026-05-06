const storageService = require("./storageService");

const scanResults = new Map();

function setMockScanResult(documentId, status) {
  scanResults.set(documentId.toString(), status);
}

function resetMockScanResults() {
  scanResults.clear();
}

async function queueDocumentScan(document) {
  return {
    queued: true,
    documentId: document._id
  };
}

async function markDocumentScanStatus(document, status) {
  document.scanStatus = status;
  document.scannedAt = new Date();

  if (status === "Clean" && document.s3QuarantineKey && !document.s3Key) {
    const targetKey = `docs/${document.orgId}/${document._id}`;
    const promoted = await storageService.promoteFromQuarantine({
      quarantineKey: document.s3QuarantineKey,
      targetKey
    });
    document.s3Key = promoted.key;
    document.s3QuarantineKey = null;
  }

  if (status === "Infected" || status === "ScanFailed") {
    document.s3Key = null;
  }

  await document.save();
  return document;
}

async function applyMockScanResultIfConfigured(document) {
  const configuredStatus = scanResults.get(document._id.toString());
  if (!configuredStatus) {
    return document;
  }

  return markDocumentScanStatus(document, configuredStatus);
}

module.exports = {
  queueDocumentScan,
  markDocumentScanStatus,
  applyMockScanResultIfConfigured,
  setMockScanResult,
  resetMockScanResults
};
