const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const env = require("../config/env");
const {
  ACCESS_TOKEN_ALGORITHM,
  ACCESS_TOKEN_ALLOWED_ALGORITHMS
} = require("../constants/auth");

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

function getMfaEncryptionKeyBuffer() {
  return Buffer.from(env.MFA_ENCRYPTION_KEY, "base64");
}

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

function base32Decode(value) {
  const normalized = String(value || "")
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/[^A-Z2-7]/g, "");

  let bits = 0;
  let byte = 0;
  const output = [];

  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      continue;
    }

    byte = (byte << 5) | index;
    bits += 5;

    if (bits >= 8) {
      output.push((byte >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(output);
}

function generateManualSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function buildOtpAuthUrl({ accountName, secret }) {
  const label = encodeURIComponent(`${env.MFA_ISSUER}:${accountName}`);
  const issuer = encodeURIComponent(env.MFA_ISSUER);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

function normalizeTotpCode(code) {
  return String(code || "").replace(/\s+/g, "");
}

function generateTotpCode(secret, forTime = Date.now()) {
  const secretBytes = base32Decode(secret);
  const counter = Math.floor(forTime / 1000 / TOTP_PERIOD_SECONDS);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));

  const digest = crypto.createHmac("sha1", secretBytes).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);

  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

function verifyTotpCode(secret, code, now = Date.now(), window = 1) {
  const normalizedCode = normalizeTotpCode(code);
  if (!/^\d{6}$/.test(normalizedCode)) {
    return false;
  }

  for (let offset = -window; offset <= window; offset += 1) {
    const time = now + offset * TOTP_PERIOD_SECONDS * 1000;
    if (generateTotpCode(secret, time) === normalizedCode) {
      return true;
    }
  }

  return false;
}

function encryptSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getMfaEncryptionKeyBuffer(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return JSON.stringify({
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64")
  });
}

function decryptSecret(encryptedValue) {
  const payload = JSON.parse(encryptedValue);
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getMfaEncryptionKeyBuffer(),
    Buffer.from(payload.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, "base64")),
    decipher.final()
  ]);

  return plaintext.toString("utf8");
}

function roleRequiresMfa(role) {
  return ["admin", "compliance_officer", "super_admin"].includes(role);
}

function signMfaTempToken(user) {
  return jwt.sign(
    {
      userId: user._id.toString(),
      purpose: "mfa_login"
    },
    env.JWT_PRIVATE_KEY,
    {
      algorithm: ACCESS_TOKEN_ALGORITHM,
      expiresIn: env.MFA_TEMP_TOKEN_EXPIRES_IN
    }
  );
}

function verifyMfaTempToken(token) {
  const payload = jwt.verify(token, env.JWT_PUBLIC_KEY, {
    algorithms: ACCESS_TOKEN_ALLOWED_ALGORITHMS
  });

  if (payload.purpose !== "mfa_login" || !payload.userId) {
    throw new Error("Invalid MFA token");
  }

  return payload;
}

module.exports = {
  TOTP_PERIOD_SECONDS,
  TOTP_DIGITS,
  generateManualSecret,
  buildOtpAuthUrl,
  normalizeTotpCode,
  generateTotpCode,
  verifyTotpCode,
  encryptSecret,
  decryptSecret,
  roleRequiresMfa,
  signMfaTempToken,
  verifyMfaTempToken
};
