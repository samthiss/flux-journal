-- Les contrats de chaque ordre du plan. 2 pour tout ce qui existe déjà :
-- c'est la taille que ces ordres ont réellement eue.
ALTER TABLE "PlanOrder" ADD COLUMN "lots" REAL NOT NULL DEFAULT 2;
