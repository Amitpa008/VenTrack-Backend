const express = require("express");

const router = express.Router();

router.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      status: "ok"
    },
    message: "VendorTrack backend is healthy"
  });
});

module.exports = router;
