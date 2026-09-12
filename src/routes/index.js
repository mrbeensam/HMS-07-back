import express from "express";

/**
 * Single router aggregator, mounted at /api/v1.
 *
 * Feature routers are added here as each phase lands. Mount order matters in
 * one place only: `/admin` is the platform control plane and is mounted first
 * so its own guard runs before anything tenant-scoped can claim the path.
 */
const router = express.Router();

router.get("/", (_req, res) => {
  res.json({
    success: true,
    data: { name: "HMS API", version: "v1" },
  });
});

export default router;
