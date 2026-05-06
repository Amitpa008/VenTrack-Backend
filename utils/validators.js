const Joi = require("joi");
const createHttpError = require("./httpError");

const aadhaarRegex = /^[2-9][0-9]{11}$/;
const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

function containsRestrictedPii(value) {
  if (typeof value !== "string") {
    return false;
  }

  return value
    .split(/\s+/)
    .some((token) => aadhaarRegex.test(token) || panRegex.test(token));
}

const restrictedFreeText = Joi.string().trim().custom((value, helpers) => {
  if (containsRestrictedPii(value)) {
    return helpers.error("any.invalid");
  }

  return value;
}, "restricted pii validation");

function rejectArrayOrObjectQueryParams(query, allowedKeys) {
  for (const [key, value] of Object.entries(query)) {
    if (!allowedKeys.includes(key)) {
      throw createHttpError(400, `Unknown query parameter: ${key}`);
    }

    if (Array.isArray(value) || (value !== null && typeof value === "object")) {
      throw createHttpError(400, `Query parameter ${key} must be a string value`);
    }
  }
}

function validatePayload(schema, payload) {
  const { value, error } = schema.validate(payload, {
    abortEarly: false,
    stripUnknown: false
  });

  if (error) {
    throw createHttpError(400, error.details[0].message);
  }

  return value;
}

function parseBooleanLike(value) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    if (value === "true") {
      return true;
    }

    if (value === "false") {
      return false;
    }
  }

  return null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

module.exports = {
  Joi,
  restrictedFreeText,
  rejectArrayOrObjectQueryParams,
  validatePayload,
  parseBooleanLike,
  escapeRegex
};
