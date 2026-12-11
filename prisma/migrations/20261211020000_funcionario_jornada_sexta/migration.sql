-- Jornada da sexta-feira quando difere de segunda a quinta (expediente 9 h + 8 h = 44 h).
ALTER TABLE "Funcionario" ADD COLUMN IF NOT EXISTS "jornadaSexta" DECIMAL(5,2);
