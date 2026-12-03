-- De quel côté le prix arrivait à la dernière touche d'une zone : 1 d'en haut,
-- -1 d'en bas, 0 pas de touche relevée. Sert à distinguer une zone touchée
-- d'une zone traversée, qui se réarment dans des sens opposés.
ALTER TABLE "ZoneTouch" ADD COLUMN "coteTouche" INTEGER NOT NULL DEFAULT 0;
