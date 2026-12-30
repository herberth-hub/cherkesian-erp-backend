-- Planejamento de Aquisições (Financeiro, só o dono): bens a comprar no ano.
CREATE TABLE IF NOT EXISTS "PlanoAquisicao" (
  "id" SERIAL NOT NULL,
  "empresaId" INTEGER NOT NULL,
  "ano" INTEGER NOT NULL,
  "titulo" TEXT NOT NULL,
  "categoria" TEXT NOT NULL,
  "modalidade" TEXT NOT NULL,
  "valor" DECIMAL(12,2),
  "entrada" DECIMAL(12,2),
  "prazo" TEXT,
  "dataAlvo" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'planejado',
  "detalhes" TEXT,
  "etapas" JSONB,
  "dependeDeId" INTEGER,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoEm" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlanoAquisicao_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PlanoAquisicao_empresaId_ano_idx" ON "PlanoAquisicao"("empresaId", "ano");
