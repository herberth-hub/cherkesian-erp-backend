-- Plano de contas GERENCIAL do ERP (leitura de resultado / DRE).
-- Idempotente: pode rodar duas vezes sem erro e sem duplicar.
CREATE TABLE IF NOT EXISTS "PlanoConta" (
  "id"              SERIAL PRIMARY KEY,
  "empresaId"       INTEGER NOT NULL,
  "codigo"          TEXT NOT NULL,
  "nome"            TEXT NOT NULL,
  "classe"          TEXT NOT NULL,
  "natureza"        TEXT NOT NULL,
  "sintetica"       BOOLEAN NOT NULL DEFAULT false,
  "naoClassificado" BOOLEAN NOT NULL DEFAULT false,
  "formula"         TEXT,
  "observacao"      TEXT,
  "ativa"           BOOLEAN NOT NULL DEFAULT true,
  "origem"          TEXT NOT NULL DEFAULT 'manual',
  "criadoEm"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "criadoPor"       TEXT,
  "atualizadoEm"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoPor"   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS "PlanoConta_empresaId_codigo_key" ON "PlanoConta"("empresaId", "codigo");

-- De-para: categoria (texto livre dos títulos, normalizada) -> conta.
CREATE TABLE IF NOT EXISTS "PlanoContaCategoria" (
  "id"            SERIAL PRIMARY KEY,
  "empresaId"     INTEGER NOT NULL,
  "chave"         TEXT NOT NULL,
  "rotulo"        TEXT NOT NULL,
  "contaCodigo"   TEXT NOT NULL,
  "situacao"      TEXT NOT NULL DEFAULT 'sugerida',
  "dependeDe"     TEXT,
  "criadoEm"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoEm"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoPor" TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS "PlanoContaCategoria_empresaId_chave_key" ON "PlanoContaCategoria"("empresaId", "chave");
CREATE INDEX IF NOT EXISTS "PlanoContaCategoria_empresaId_contaCodigo_idx" ON "PlanoContaCategoria"("empresaId", "contaCodigo");
