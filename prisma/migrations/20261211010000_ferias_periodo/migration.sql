-- Controle de férias: período aquisitivo / limite do concessivo por colaborador
-- (relatório da contabilidade). Só cria tabela; idempotente.
CREATE TABLE IF NOT EXISTS "FeriasPeriodo" (
    "id" SERIAL NOT NULL,
    "funcionarioId" INTEGER NOT NULL,
    "aquisitivoInicio" TIMESTAMP(3) NOT NULL,
    "aquisitivoFim" TIMESTAMP(3) NOT NULL,
    "limite" TIMESTAMP(3) NOT NULL,
    "diasDireito" INTEGER NOT NULL DEFAULT 30,
    "diasGozados" INTEGER NOT NULL DEFAULT 0,
    "fonte" TEXT NOT NULL DEFAULT 'manual',
    "obs" TEXT,
    "atualizadoPor" TEXT,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FeriasPeriodo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FeriasPeriodo_funcionarioId_aquisitivoInicio_key" ON "FeriasPeriodo"("funcionarioId", "aquisitivoInicio");
DO $$ BEGIN
  ALTER TABLE "FeriasPeriodo" ADD CONSTRAINT "FeriasPeriodo_funcionarioId_fkey"
    FOREIGN KEY ("funcionarioId") REFERENCES "Funcionario"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
