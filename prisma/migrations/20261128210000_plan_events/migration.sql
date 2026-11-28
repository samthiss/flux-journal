-- Le fil de la journée : ce que le journal a fait et quand.
CREATE TABLE "PlanEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "day" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "warn" TEXT
);
CREATE INDEX "PlanEvent_day_idx" ON "PlanEvent"("day");
