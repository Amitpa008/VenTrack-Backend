const { generateKeyPairSync } = require("node:crypto");
const crypto = require("node:crypto");

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048
});

process.env.NODE_ENV = "test";
process.env.PORT = "4001";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/vendortrack-test";
process.env.FRONTEND_ORIGIN = "http://localhost:3000";
process.env.JWT_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" });
process.env.JWT_PUBLIC_KEY = publicKey.export({ type: "spki", format: "pem" });
process.env.ACCESS_TOKEN_EXPIRES_IN = "15m";
process.env.REFRESH_TOKEN_DAYS = "7";
process.env.COOKIE_SECURE = "false";
process.env.COOKIE_SAMESITE = "Lax";
process.env.MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
process.env.MFA_ISSUER = "VendorTrack Test";
process.env.MFA_TEMP_TOKEN_EXPIRES_IN = "5m";
process.env.MFA_ENFORCE_REQUIRED_ROLES = "false";
process.env.SECURITY_ENFORCE_CSP = "false";
process.env.MAX_UPLOAD_BYTES = "10485760";
process.env.RATE_LIMIT_ENABLED = "false";
process.env.REDIS_URL = "";

module.exports = {
  privateKey: process.env.JWT_PRIVATE_KEY,
  publicKey: process.env.JWT_PUBLIC_KEY
};
