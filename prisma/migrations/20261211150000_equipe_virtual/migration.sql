-- Equipe virtual: agentes de IA no Telegram (vínculos, tarefas, conversa).
CREATE TABLE IF NOT EXISTS "EquipeVinculo" (
  "id" SERIAL PRIMARY KEY,
  "empresaId" INTEGER NOT NULL,
  "tipo" TEXT NOT NULL,
  "telegramId" TEXT NOT NULL,
  "usuarioId" INTEGER,
  "username" TEXT,
  "nome" TEXT,
  "ativo" BOOLEAN NOT NULL DEFAULT true,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "EquipeVinculo_empresaId_tipo_telegramId_key" ON "EquipeVinculo"("empresaId", "tipo", "telegramId");
CREATE INDEX IF NOT EXISTS "EquipeVinculo_usuarioId_idx" ON "EquipeVinculo"("usuarioId");

CREATE TABLE IF NOT EXISTS "EquipeTarefa" (
  "id" SERIAL PRIMARY KEY,
  "empresaId" INTEGER NOT NULL,
  "titulo" TEXT NOT NULL,
  "descricao" TEXT,
  "agente" TEXT,
  "responsavelId" INTEGER,
  "criadaPor" TEXT NOT NULL,
  "solicitanteId" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'aberta',
  "prazo" TIMESTAMP(3),
  "resultado" TEXT,
  "chatId" TEXT,
  "ultimaCobranca" TIMESTAMP(3),
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "concluidaEm" TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS "EquipeTarefa_empresaId_status_idx" ON "EquipeTarefa"("empresaId", "status");
CREATE INDEX IF NOT EXISTS "EquipeTarefa_responsavelId_status_idx" ON "EquipeTarefa"("responsavelId", "status");

CREATE TABLE IF NOT EXISTS "EquipeMensagem" (
  "id" SERIAL PRIMARY KEY,
  "empresaId" INTEGER NOT NULL,
  "chatId" TEXT NOT NULL,
  "autor" TEXT NOT NULL,
  "agente" TEXT,
  "texto" TEXT NOT NULL,
  "chave" TEXT,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "EquipeMensagem_chave_key" ON "EquipeMensagem"("chave");
CREATE INDEX IF NOT EXISTS "EquipeMensagem_chatId_criadoEm_idx" ON "EquipeMensagem"("chatId", "criadoEm");
