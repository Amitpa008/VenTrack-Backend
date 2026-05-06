const multer = require("multer");
const createHttpError = require("../utils/httpError");
const { maxUploadSizeBytes } = require("../services/documentService");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: maxUploadSizeBytes
  }
});

function singleFileUpload(fieldName) {
  return (req, res, next) => {
    upload.single(fieldName)(req, res, (error) => {
      if (!error) {
        next();
        return;
      }

      if (error.code === "LIMIT_FILE_SIZE") {
        next(createHttpError(400, "File exceeds maximum allowed size"));
        return;
      }

      next(createHttpError(400, error.message));
    });
  };
}

module.exports = {
  singleFileUpload
};
