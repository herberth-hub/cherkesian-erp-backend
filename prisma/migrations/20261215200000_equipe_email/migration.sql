-- Leitura de e-mail da equipe virtual (Gmail só leitura): caixas, e-mails vistos
-- (sem corpo) e ações que esperam o código do dono. Só cria tabelas novas.
CREATE TABLE IF NOT EXISTS "EquipeEmailCaixa" (
    "id" SERIAL NOT NULL,
    "empresaId" INTEGER NOT NULL,
    "persona" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "filtroPara" TEXT,
    "refreshCifrado" TEXT NOT NULL,
    "donoUsuarioId" INTEGER NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "ultimaVarredura" TIMESTAMP(3),
    "ultimoErro" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EquipeEmailCaixa_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "EquipeEmailCaixa_empresaId_persona_email_key" ON "EquipeEmailCaixa"("empresaId", "persona", "email");

CREATE TABLE IF NOT EXISTS "EquipeEmailVisto" (
    "id" SERIAL NOT NULL,
    "caixaId" INTEGER NOT NULL,
    "gmailId" TEXT NOT NULL,
    "remetente" TEXT,
    "assunto" TEXT,
    "messageId" TEXT,
    "recebidoEm" TIMESTAMP(3),
    "classe" TEXT NOT NULL,
    "avisado" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EquipeEmailVisto_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "EquipeEmailVisto_caixaId_gmailId_key" ON "EquipeEmailVisto"("caixaId", "gmailId");
CREATE INDEX IF NOT EXISTS "EquipeEmailVisto_caixaId_criadoEm_idx" ON "EquipeEmailVisto"("caixaId", "criadoEm");

CREATE TABLE IF NOT EXISTS "EquipeEmailAcao" (
    "id" SERIAL NOT NULL,
    "empresaId" INTEGER NOT NULL,
    "vistoId" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'aguardando',
    "pedidoId" INTEGER,
    "contaPagarId" INTEGER,
    "dados" JSONB,
    "chatId" TEXT NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "feitoPor" TEXT,
    "feitoEm" TIMESTAMP(3),
    "resultado" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EquipeEmailAcao_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "EquipeEmailAcao_codigo_key" ON "EquipeEmailAcao"("codigo");
CREATE INDEX IF NOT EXISTS "EquipeEmailAcao_empresaId_estado_idx" ON "EquipeEmailAcao"("empresaId", "estado");
