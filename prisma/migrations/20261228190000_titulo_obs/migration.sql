-- Observação interna nos títulos a receber e a pagar (ex.: duplicata descontada,
-- borderô, juros, IOF e conta escrow). Colunas nulas: nada muda nos títulos atuais.
ALTER TABLE "ContaReceber" ADD COLUMN IF NOT EXISTS "obs" TEXT;
ALTER TABLE "ContaPagar" ADD COLUMN IF NOT EXISTS "obs" TEXT;

-- Duplicata descontada (antecipação): fica aberta para acompanhar o pagamento
-- do cliente à instituição, mas sai das projeções de "a receber".
ALTER TABLE "ContaReceber" ADD COLUMN IF NOT EXISTS "antecipadoEm" TIMESTAMP(3);
ALTER TABLE "ContaReceber" ADD COLUMN IF NOT EXISTS "antecipacao" TEXT;
ALTER TABLE "ContaReceber" ADD COLUMN IF NOT EXISTS "antecipacaoJuros" DECIMAL(12,2);
