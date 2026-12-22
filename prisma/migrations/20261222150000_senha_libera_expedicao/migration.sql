-- Senha (hash bcrypt) que libera expedir item de produção sem OP. Nasceu do PV205.
ALTER TABLE "Empresa" ADD COLUMN IF NOT EXISTS "senhaLiberaExpedicao" TEXT;
