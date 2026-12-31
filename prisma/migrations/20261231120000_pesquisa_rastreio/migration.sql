-- Pós-venda: rastreio do convite (e-mail aberto e pesquisa aberta pelo link).
ALTER TABLE "PesquisaSatisfacao" ADD COLUMN IF NOT EXISTS "abertoEm" TIMESTAMP(3);
ALTER TABLE "PesquisaSatisfacao" ADD COLUMN IF NOT EXISTS "aberturas" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PesquisaSatisfacao" ADD COLUMN IF NOT EXISTS "visitadaEm" TIMESTAMP(3);
ALTER TABLE "PesquisaSatisfacao" ADD COLUMN IF NOT EXISTS "visitas" INTEGER NOT NULL DEFAULT 0;
