-- Rendimento da malha comprada por quilo: quantas peças 1 kg rende em média.
-- A ficha do produto usa para sugerir o consumo por peça (1 ÷ rendimento + folga).
-- Só acrescenta uma coluna opcional; nada existente é alterado. Idempotente.
ALTER TABLE "Material" ADD COLUMN IF NOT EXISTS "pecasPorKg" DECIMAL(8,2);
