-- Comprovantes de pagamento por colaborador (holerite, vale, VT, VR, 13º, férias).
-- Só cria tabela nova; idempotente.
CREATE TABLE IF NOT EXISTS "FuncionarioComprovante" (
    "id" SERIAL NOT NULL,
    "funcionarioId" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL,
    "competencia" TEXT NOT NULL,
    "valor" DECIMAL(12,2),
    "pagoEm" TIMESTAMP(3),
    "arquivo" TEXT NOT NULL,
    "arquivoNome" TEXT,
    "obs" TEXT,
    "criadoPor" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FuncionarioComprovante_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FuncionarioComprovante_funcionarioId_competencia_idx" ON "FuncionarioComprovante"("funcionarioId", "competencia");
DO $$ BEGIN
  ALTER TABLE "FuncionarioComprovante" ADD CONSTRAINT "FuncionarioComprovante_funcionarioId_fkey"
    FOREIGN KEY ("funcionarioId") REFERENCES "Funcionario"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
