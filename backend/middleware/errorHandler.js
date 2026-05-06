function notFoundHandler(req, res, next) {
  const error = new Error("Route not found");
  error.statusCode = 404;
  next(error);
}

function errorHandler(error, req, res, next) {
  let statusCode = error.statusCode || 500;
  let message = statusCode === 500 ? "Internal server error" : error.message;

  if (error.type === "entity.too.large") {
    statusCode = 413;
    message = "Request body exceeds the maximum allowed size";
  }

  if (error.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Invalid JSON payload";
  }

  const response = {
    success: false,
    message,
    requestId: req.id || null
  };

  if (process.env.NODE_ENV !== "production" && error.details) {
    response.details = error.details;
  }

  if (statusCode >= 500) {
    console.error(`[${req.id || "no-request-id"}]`, error.message);
  }

  res.status(statusCode).json(response);
}

module.exports = {
  notFoundHandler,
  errorHandler
};
