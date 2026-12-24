-- Gaveteiro com trava (23/12/2026): armário, gavetas, retiradas com QR de uso único e eventos do armário.
CREATE TABLE IF NOT EXISTS "Armario" (
  "id" SERIAL NOT NULL,
  "empresaId" INTEGER NOT NULL,
  "nome" TEXT NOT NULL,
  "local" TEXT,
  "chaveHash" TEXT,
  "chavePrefixo" TEXT,
  "ativo" BOOLEAN NOT NULL DEFAULT true,
  "ultimoContato" TIMESTAMP(3),
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Armario_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Armario_chaveHash_key" ON "Armario"("chaveHash");
CREATE INDEX IF NOT EXISTS "Armario_empresaId_idx" ON "Armario"("empresaId");

CREATE TABLE IF NOT EXISTS "Gaveta" (
  "id" SERIAL NOT NULL,
  "armarioId" INTEGER NOT NULL,
  "numero" INTEGER NOT NULL,
  "materialId" INTEGER,
  "descricao" TEXT,
  "ativo" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "Gaveta_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Gaveta_armarioId_numero_key" ON "Gaveta"("armarioId", "numero");
DO $$ BEGIN
  ALTER TABLE "Gaveta" ADD CONSTRAINT "Gaveta_armarioId_fkey" FOREIGN KEY ("armarioId") REFERENCES "Armario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "RetiradaGaveta" (
  "id" SERIAL NOT NULL,
  "empresaId" INTEGER NOT NULL,
  "numero" TEXT NOT NULL,
  "gavetaId" INTEGER NOT NULL,
  "materialId" INTEGER,
  "quantidade" DECIMAL(12,3) NOT NULL,
  "unidade" TEXT NOT NULL DEFAULT 'un',
  "destino" TEXT,
  "baixar" BOOLEAN NOT NULL DEFAULT true,
  "status" TEXT NOT NULL DEFAULT 'pendente',
  "codigoHash" TEXT NOT NULL,
  "expiraEm" TIMESTAMP(3) NOT NULL,
  "abertaEm" TIMESTAMP(3),
  "movimentoId" INTEGER,
  "solicitadoPor" TEXT,
  "canceladoPor" TEXT,
  "obs" TEXT,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RetiradaGaveta_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RetiradaGaveta_codigoHash_key" ON "RetiradaGaveta"("codigoHash");
CREATE UNIQUE INDEX IF NOT EXISTS "RetiradaGaveta_empresaId_numero_key" ON "RetiradaGaveta"("empresaId", "numero");
CREATE INDEX IF NOT EXISTS "RetiradaGaveta_empresaId_status_idx" ON "RetiradaGaveta"("empresaId", "status");

CREATE TABLE IF NOT EXISTS "EventoGaveta" (
  "id" SERIAL NOT NULL,
  "empresaId" INTEGER NOT NULL,
  "armarioId" INTEGER NOT NULL,
  "gavetaId" INTEGER,
  "retiradaId" INTEGER,
  "tipo" TEXT NOT NULL,
  "motivo" TEXT,
  "ip" TEXT,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EventoGaveta_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "EventoGaveta_empresaId_criadoEm_idx" ON "EventoGaveta"("empresaId", "criadoEm");
CREATE INDEX IF NOT EXISTS "EventoGaveta_armarioId_criadoEm_idx" ON "EventoGaveta"("armarioId", "criadoEm");
