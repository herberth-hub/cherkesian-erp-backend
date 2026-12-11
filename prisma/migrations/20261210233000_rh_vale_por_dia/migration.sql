-- VT e VR por dia trabalhado + dias sem expediente da empresa (férias coletivas, recesso).
-- Só acrescenta colunas e tabela; idempotente.
ALTER TABLE "Funcionario" ADD COLUMN IF NOT EXISTS "valeTransporteDia" DECIMAL(12,2);
ALTER TABLE "Funcionario" ADD COLUMN IF NOT EXISTS "valeRefeicaoDia" DECIMAL(12,2);
CREATE TABLE IF NOT EXISTS "RhRecesso" (
    "id" SERIAL NOT NULL,
    "empresaId" INTEGER NOT NULL,
    "inicio" TIMESTAMP(3) NOT NULL,
    "fim" TIMESTAMP(3) NOT NULL,
    "descricao" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RhRecesso_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RhRecesso_empresaId_inicio_idx" ON "RhRecesso"("empresaId", "inicio");
