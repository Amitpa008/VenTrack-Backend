const path = require("path");
const dotenv = require("dotenv");

dotenv.config({ path: path.join(__dirname, "..", ".env") });

const allowedNodeEnvs = new Set(["development", "test", "production"]);
const allowedCookieSameSiteValues = new Set(["Lax", "Strict", "None"]);

function requireString(name, fallback) {
  const rawValue = process.env[name] ?? fallback;

  if (typeof rawValue !== "string" || rawValue.trim() === "") {
    throw new Error(`Environment variable ${name} is required.`);
  }

  return rawValue.trim();
}

function requirePort(name, fallback) {
  const value = Number(requireString(name, fallback));

  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Environment variable ${name} must be a valid port.`);
  }

  return value;
}

function requireBoolean(name, fallback) {
  const rawValue = requireString(name, fallback);

  if (rawValue !== "true" && rawValue !== "false") {
    throw new Error(`Environment variable ${name} must be true or false.`);
  }

  return rawValue === "true";
}

function requirePositiveInteger(name, fallback) {
  const value = Number(requireString(name, fallback));

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer.`);
  }

  return value;
}

function requireEnum(name, allowedValues, fallback) {
  const value = requireString(name, fallback);

  if (!allowedValues.has(value)) {
    throw new Error(`Environment variable ${name} must be one of: ${Array.from(allowedValues).join(", ")}.`);
  }

  return value;
}

function normalizePem(value) {
  return value.replace(/\\n/g, "\n");
}

function requireBase64Key(name) {
  const value = requireString(name);
  const buffer = Buffer.from(value, "base64");

  if (buffer.length !== 32) {
    throw new Error(`Environment variable ${name} must be a base64-encoded 32-byte key.`);
  }

  return value;
}

function requireOriginList(name, fallback) {
  const value = requireString(name, fallback);
  const origins = value.split(",").map((entry) => entry.trim()).filter(Boolean);

  if (origins.length === 0) {
    throw new Error(`Environment variable ${name} must include at least one origin.`);
  }

  origins.forEach((origin) => {
    if (origin === "*") {
      return;
    }

    try {
      // eslint-disable-next-line no-new
      new URL(origin);
    } catch (error) {
      throw new Error(`Environment variable ${name} contains an invalid origin: ${origin}`);
    }
  });

  return origins;
}

const resolvedNodeEnv = requireString("NODE_ENV", "development");

const env = {
  NODE_ENV: resolvedNodeEnv,
  PORT: requirePort("PORT", "4000"),
  MONGODB_URI: requireString("MONGODB_URI"),
  FRONTEND_ORIGIN: requireOriginList("FRONTEND_ORIGIN", "http://localhost:3000"),
  JWT_PRIVATE_KEY: normalizePem(requireString("JWT_PRIVATE_KEY")),
  JWT_PUBLIC_KEY: normalizePem(requireString("JWT_PUBLIC_KEY")),
  ACCESS_TOKEN_EXPIRES_IN: requireString("ACCESS_TOKEN_EXPIRES_IN"),
  REFRESH_TOKEN_DAYS: requirePositiveInteger("REFRESH_TOKEN_DAYS"),
  COOKIE_SECURE: requireBoolean("COOKIE_SECURE", "false"),
  COOKIE_SAMESITE: requireEnum("COOKIE_SAMESITE", allowedCookieSameSiteValues, resolvedNodeEnv === "production" ? "None" : "Lax"),
  MFA_ENCRYPTION_KEY: requireBase64Key("MFA_ENCRYPTION_KEY"),
  MFA_ISSUER: requireString("MFA_ISSUER"),
  MFA_TEMP_TOKEN_EXPIRES_IN: requireString("MFA_TEMP_TOKEN_EXPIRES_IN"),
  MFA_ENFORCE_REQUIRED_ROLES: requireBoolean("MFA_ENFORCE_REQUIRED_ROLES", "false"),
  SECURITY_ENFORCE_CSP: requireBoolean("SECURITY_ENFORCE_CSP", "false"),
  MAX_UPLOAD_BYTES: requirePositiveInteger("MAX_UPLOAD_BYTES", String(10 * 1024 * 1024)),
  RATE_LIMIT_ENABLED: requireBoolean("RATE_LIMIT_ENABLED", "true"),
  REDIS_URL: process.env.REDIS_URL?.trim() || null
};

if (!allowedNodeEnvs.has(env.NODE_ENV)) {
  throw new Error("Environment variable NODE_ENV must be development, test, or production.");
}

if (env.NODE_ENV === "production" && env.FRONTEND_ORIGIN.includes("*")) {
  throw new Error("FRONTEND_ORIGIN cannot use a wildcard in production.");
}

if (env.NODE_ENV === "production" && env.COOKIE_SAMESITE === "None" && !env.COOKIE_SECURE) {
  throw new Error("COOKIE_SECURE must be true when COOKIE_SAMESITE=None in production.");
}

module.exports = env;
