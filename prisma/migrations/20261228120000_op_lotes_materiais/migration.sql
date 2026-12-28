-- De onde veio a matéria-prima cortada (lote/nota de cada tecido), gravado no corte.
ALTER TABLE "OP" ADD COLUMN IF NOT EXISTS "lotesMateriais" JSONB;
