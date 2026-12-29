-- Comissão de 2,5% do Herberth vale para TODO título quitado, com ou sem pedido.
-- Título sem pedido (lançamento manual, NF avulsa, importados) não tinha onde
-- pendurar a comissão: pedidoId passa a ser opcional e a origem vira o título.
ALTER TABLE "Comissao" ALTER COLUMN "pedidoId" DROP NOT NULL;
ALTER TABLE "Comissao" ADD COLUMN IF NOT EXISTS "contaReceberId" INTEGER;
CREATE INDEX IF NOT EXISTS "Comissao_contaReceberId_idx" ON "Comissao"("contaReceberId");
