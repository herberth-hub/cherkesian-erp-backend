-- Política de expedição: canal de cotação de frete nas transportadoras homologadas
-- e a embalagem escolhida no pedido (caixa ou fardo) para o plano de embalagem.
-- Só acrescenta colunas opcionais; nada existente é alterado. Idempotente.
ALTER TABLE "Transportadora" ADD COLUMN IF NOT EXISTS "contato" TEXT;
ALTER TABLE "Transportadora" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "Transportadora" ADD COLUMN IF NOT EXISTS "whatsapp" TEXT;
ALTER TABLE "Transportadora" ADD COLUMN IF NOT EXISTS "homologada" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Pedido" ADD COLUMN IF NOT EXISTS "embalagemPreferida" TEXT;
