-- CreateTable
CREATE TABLE "SessionOpen" (
    "symbol" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "price" REAL NOT NULL,
    "at" DATETIME NOT NULL,

    PRIMARY KEY ("symbol", "day")
);
