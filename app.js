const express = require("express");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const env = require("./config/env");
const authRoutes = require("./routes/authRoutes");
const healthRoutes = require("./routes/healthRoutes");
const vendorRoutes = require("./routes/vendorRoutes");
const siteRoutes = require("./routes/siteRoutes");
const submissionRoutes = require("./routes/submissionRoutes");
const vendorFilingRoutes = require("./routes/vendorFilingRoutes");
const documentRoutes = require("./routes/documentRoutes");
const deficiencyRoutes = require("./routes/deficiencyRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const reportRoutes = require("./routes/reportRoutes");
const userRoutes = require("./routes/userRoutes");
const settingsRoutes = require("./routes/settingsRoutes");
const auditLogRoutes = require("./routes/auditLogRoutes");
const {
  requestIdMiddleware,
  corsMiddleware,
  rejectHttpParameterPollution,
  noSqlInjectionGuard
} = require("./middleware/security");
const { notFoundHandler, errorHandler } = require("./middleware/errorHandler");

const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(requestIdMiddleware);
app.use(corsMiddleware);
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"]
      },
      reportOnly: !env.SECURITY_ENFORCE_CSP
    },
    frameguard: { action: "deny" },
    noSniff: true,
    referrerPolicy: { policy: "no-referrer" },
    hsts: env.NODE_ENV === "production",
    permittedCrossDomainPolicies: false
  })
);
app.use((req, res, next) => {
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  next();
});
app.use(cookieParser());
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false, limit: "50kb" }));
app.use(rejectHttpParameterPollution);
app.use(noSqlInjectionGuard);

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/vendors", vendorRoutes);
app.use("/api/v1/sites", siteRoutes);
app.use("/api/v1/submissions", submissionRoutes);
app.use("/api/v1/vendor-filing", vendorFilingRoutes);
app.use("/api/v1/documents", documentRoutes);
app.use("/api/v1/deficiencies", deficiencyRoutes);
app.use("/api/v1/dashboard", dashboardRoutes);
app.use("/api/v1/reports", reportRoutes);
app.use("/api/v1/users", userRoutes);
app.use("/api/v1/settings", settingsRoutes);
app.use("/api/v1/audit-log", auditLogRoutes);
app.use("/api/v1", healthRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
