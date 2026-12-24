-- Material EMERGENCIAL por linha da receita (ex.: Oxford no lugar da Alfaiataria).
ALTER TABLE "Consumo" ADD COLUMN IF NOT EXISTS "substitutoId" INTEGER;
