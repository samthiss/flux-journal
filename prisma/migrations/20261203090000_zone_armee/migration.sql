-- Le côté armé d'une zone : 1 achat, -1 vente, 0 pas armé.
-- 0 pour tout ce qui existe : la prochaine lecture des bougies le recalcule
-- depuis l'ouverture de la séance, et une zone non armée n'est pas jouable.
ALTER TABLE "ZoneTouch" ADD COLUMN "arme" INTEGER NOT NULL DEFAULT 0;
