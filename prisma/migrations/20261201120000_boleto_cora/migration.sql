-- Boleto emitido pela API do Cora: o ERP guarda o id do banco para consultar o pagamento e dar baixa sozinho.
-- IF NOT EXISTS: a migracao roda no start do servico e o deploy pode repetir.
ALTER TABLE "Boleto" ADD COLUMN IF NOT EXISTS "provedor" TEXT NOT NULL DEFAULT 'cnab';
ALTER TABLE "Boleto" ADD COLUMN IF NOT EXISTS "externoId" TEXT;
ALTER TABLE "Boleto" ADD COLUMN IF NOT EXISTS "pdfUrl" TEXT;
ALTER TABLE "Boleto" ADD COLUMN IF NOT EXISTS "pixCopiaCola" TEXT;
CREATE INDEX IF NOT EXISTS "Boleto_provedor_status_idx" ON "Boleto"("provedor", "status");
