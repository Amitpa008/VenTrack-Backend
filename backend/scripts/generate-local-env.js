const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const rootDir = path.join(__dirname, "..", "..");
const serverEnvPath = path.join(rootDir, "server", ".env");
const clientEnvPath = path.join(rootDir, "client", ".env");
const forceWrite = process.argv.includes("--force");

function ensureDirectory(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function fileExists(filePath) {
  return fs.existsSync(filePath);
}

function createJwtKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048
  });

  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n"),
    publicKey: publicKey.export({ type: "spki", format: "pem" }).replace(/\n/g, "\\n")
  };
}

function buildServerEnv() {
  const keys = createJwtKeyPair();
  const mfaEncryptionKey = crypto.randomBytes(32).toString("base64");

  return [
    "NODE_ENV=development",
    "PORT=5000",
    "MONGODB_URI=mongodb://127.0.0.1:27017/vendortrack_local",
    "FRONTEND_ORIGIN=http://localhost:5173",
    `JWT_PRIVATE_KEY="${keys.privateKey}"`,
    `JWT_PUBLIC_KEY="${keys.publicKey}"`,
    "ACCESS_TOKEN_EXPIRES_IN=15m",
    "REFRESH_TOKEN_DAYS=7",
    "COOKIE_SECURE=false",
    "COOKIE_SAMESITE=Lax",
    `MFA_ENCRYPTION_KEY=${mfaEncryptionKey}`,
    "MFA_ISSUER=VendorTrack Local",
    "MFA_TEMP_TOKEN_EXPIRES_IN=5m",
    "MFA_ENFORCE_REQUIRED_ROLES=false",
    "SECURITY_ENFORCE_CSP=false",
    "MAX_UPLOAD_BYTES=10485760",
    "RATE_LIMIT_ENABLED=false",
    "REDIS_URL=",
    ""
  ].join("\n");
}

function buildClientEnv() {
  return [
    "VITE_API_BASE_URL=http://localhost:5000/api/v1",
    ""
  ].join("\n");
}

function writeEnvFile(filePath, contents, label) {
  if (fileExists(filePath) && !forceWrite) {
    console.log(`${label} already exists. Skipping. Re-run with --force to overwrite.`);
    return "skipped";
  }

  ensureDirectory(filePath);
  fs.writeFileSync(filePath, contents, "utf8");
  console.log(`${label} ${fileExists(filePath) && forceWrite ? "overwritten" : "created"} at ${filePath}`);
  return "written";
}

function main() {
  const serverResult = writeEnvFile(serverEnvPath, buildServerEnv(), "server/.env");
  const clientResult = writeEnvFile(clientEnvPath, buildClientEnv(), "client/.env");

  if (serverResult === "skipped" && clientResult === "skipped") {
    console.log("No files changed.");
  } else {
    console.log("Local development environment files are ready.");
  }
}

main();
