-- Lote do tecido como vem na NF do fornecedor (etiqueta de lote / rastreio da peça).
ALTER TABLE "NotaEntradaItem" ADD COLUMN IF NOT EXISTS "lote" TEXT;
