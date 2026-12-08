-- Serviços de facção: tabela de preço por FACÇÃO × PRODUTO × SERVIÇO.
-- Só cria; nada existente é alterado. Idempotente (pode rodar de novo).
CREATE TABLE IF NOT EXISTS "FaccaoServico" (
    "id" SERIAL NOT NULL,
    "empresaId" INTEGER NOT NULL,
    "fornecedorId" INTEGER NOT NULL,
    "produtoId" INTEGER NOT NULL,
    "servico" TEXT NOT NULL,
    "preco" DECIMAL(12,2) NOT NULL,
    "obs" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "criadoPor" TEXT,
    "atualizadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoPor" TEXT,

    CONSTRAINT "FaccaoServico_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FaccaoServico_fornecedorId_produtoId_servico_key" ON "FaccaoServico"("fornecedorId", "produtoId", "servico");
CREATE INDEX IF NOT EXISTS "FaccaoServico_empresaId_produtoId_idx" ON "FaccaoServico"("empresaId", "produtoId");
CREATE INDEX IF NOT EXISTS "FaccaoServico_fornecedorId_idx" ON "FaccaoServico"("fornecedorId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FaccaoServico_fornecedorId_fkey') THEN
    ALTER TABLE "FaccaoServico" ADD CONSTRAINT "FaccaoServico_fornecedorId_fkey" FOREIGN KEY ("fornecedorId") REFERENCES "Fornecedor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FaccaoServico_produtoId_fkey') THEN
    ALTER TABLE "FaccaoServico" ADD CONSTRAINT "FaccaoServico_produtoId_fkey" FOREIGN KEY ("produtoId") REFERENCES "Produto"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
