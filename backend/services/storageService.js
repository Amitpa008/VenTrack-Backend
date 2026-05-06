const crypto = require("node:crypto");

class MockStorageAdapter {
  constructor() {
    this.objects = new Map();
  }

  async uploadToQuarantine({ buffer, fileName, mimeType }) {
    const key = `quarantine/${crypto.randomUUID()}-${fileName}`;
    this.objects.set(key, { buffer, fileName, mimeType });
    return { key };
  }

  async promoteFromQuarantine({ quarantineKey, targetKey }) {
    const object = this.objects.get(quarantineKey);
    if (object) {
      this.objects.set(targetKey, object);
    }
    return { key: targetKey };
  }

  async generateSignedUrl({ key, fileName, expiresInSeconds }) {
    return `mock://download/${encodeURIComponent(key)}?file=${encodeURIComponent(fileName)}&expiresIn=${expiresInSeconds}`;
  }

  async readObjectBuffer({ key }) {
    const object = this.objects.get(key);
    if (!object) {
      throw new Error("Stored object not found");
    }

    return object.buffer;
  }

  reset() {
    this.objects.clear();
  }
}

let activeAdapter = new MockStorageAdapter();

function setStorageAdapter(adapter) {
  activeAdapter = adapter;
}

function resetStorageAdapter() {
  activeAdapter = new MockStorageAdapter();
}

async function uploadToQuarantine(payload) {
  return activeAdapter.uploadToQuarantine(payload);
}

async function promoteFromQuarantine(payload) {
  return activeAdapter.promoteFromQuarantine(payload);
}

async function generateSignedUrl(payload) {
  return activeAdapter.generateSignedUrl(payload);
}

async function readObjectBuffer(payload) {
  if (typeof activeAdapter.readObjectBuffer !== "function") {
    throw new Error("Active storage adapter does not support reading object content");
  }

  return activeAdapter.readObjectBuffer(payload);
}

module.exports = {
  uploadToQuarantine,
  promoteFromQuarantine,
  generateSignedUrl,
  readObjectBuffer,
  setStorageAdapter,
  resetStorageAdapter
};
