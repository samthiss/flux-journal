-- CreateTable
CREATE TABLE "PlanLevelColor" (
    "symbol" TEXT NOT NULL,
    "level" REAL NOT NULL,
    "color" TEXT NOT NULL,

    PRIMARY KEY ("symbol", "level")
);
