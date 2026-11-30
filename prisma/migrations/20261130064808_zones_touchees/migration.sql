-- AlterTable
ALTER TABLE "SessionOpen" ADD COLUMN "seenUpTo" DATETIME;

-- CreateTable
CREATE TABLE "ZoneTouch" (
    "symbol" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "level" REAL NOT NULL,
    "lastTouchAt" DATETIME NOT NULL,
    "awayTicks" REAL NOT NULL,

    PRIMARY KEY ("symbol", "day", "level")
);
