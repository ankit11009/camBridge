ALTER TABLE "Recording" ADD COLUMN "failed" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Camera_ownerId_createdAt_idx" ON "Camera"("ownerId", "createdAt");
CREATE INDEX "Recording_cameraId_startedAt_idx" ON "Recording"("cameraId", "startedAt");
