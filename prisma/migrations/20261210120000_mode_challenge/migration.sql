-- Le mode challenge : la taille montée tant qu'un compte n'est pas passé.
--
-- Éteint par défaut, y compris sur la ligne déjà en place : la taille du plan
-- est celle d'un compte financé, et c'est l'état normal. Les tailles sont dans
-- src/lib/planSize.ts.
ALTER TABLE "PushPrefs" ADD COLUMN "challenge" BOOLEAN NOT NULL DEFAULT false;
