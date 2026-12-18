-- Sugestão de encaixe do CAD/Audaces na ficha do produto (sai na OP e no plano de corte).
ALTER TABLE "Produto" ADD COLUMN IF NOT EXISTS "encaixes" JSONB;
