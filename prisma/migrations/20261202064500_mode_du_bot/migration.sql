-- La case « poser tout seul » devient un niveau d'automatisation à trois
-- positions. La valeur en place est conservée : cochée = complète, décochée =
-- semi, qui est exactement ce qu'elle faisait.
ALTER TABLE "PushPrefs" ADD COLUMN "botMode" TEXT NOT NULL DEFAULT 'semi';

UPDATE "PushPrefs" SET "botMode" = CASE WHEN "autoPose" THEN 'complete' ELSE 'semi' END;

ALTER TABLE "PushPrefs" DROP COLUMN "autoPose";
