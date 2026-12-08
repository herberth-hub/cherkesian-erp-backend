-- Pos-venda: pesquisa de satisfacao por entrega (canhoto assinado ou N dias apos a saida).
-- So CRIA tabelas novas; nao altera nenhuma existente.
-- IF NOT EXISTS: a migracao roda no start do servico e o deploy pode repetir.
CREATE TABLE IF NOT EXISTS "PosVendaConfig" (
    "id" SERIAL NOT NULL,
    "empresaId" INTEGER NOT NULL,
    "automatico" BOOLEAN NOT NULL DEFAULT false,
    "diasAposSaida" INTEGER NOT NULL DEFAULT 5,
    "intervaloDias" INTEGER NOT NULL DEFAULT 15,
    "horario" TEXT NOT NULL DEFAULT '09:00',
    "copiaPara" TEXT,
    "desde" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ultimoRunEm" TIMESTAMP(3),
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PosVendaConfig_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PosVendaConfig_empresaId_key" ON "PosVendaConfig"("empresaId");

CREATE TABLE IF NOT EXISTS "PesquisaSatisfacao" (
    "id" SERIAL NOT NULL,
    "empresaId" INTEGER NOT NULL,
    "expedicaoId" INTEGER NOT NULL,
    "pedidoId" INTEGER,
    "clienteId" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pendente',
    "entregueEm" TIMESTAMP(3) NOT NULL,
    "entregaOrigem" TEXT NOT NULL,
    "emailDestino" TEXT,
    "enviadaEm" TIMESTAMP(3),
    "envios" INTEGER NOT NULL DEFAULT 0,
    "respondidaEm" TIMESTAMP(3),
    "notaAtendimento" INTEGER,
    "notaQualidade" INTEGER,
    "notaPrazo" INTEGER,
    "notaPedido" INTEGER,
    "recomenda" INTEGER,
    "comentario" TEXT,
    "respondeuNome" TEXT,
    "respondeuIp" TEXT,
    "tratadaEm" TIMESTAMP(3),
    "tratadaPor" TEXT,
    "tratativa" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PesquisaSatisfacao_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PesquisaSatisfacao_expedicaoId_key" ON "PesquisaSatisfacao"("expedicaoId");
CREATE UNIQUE INDEX IF NOT EXISTS "PesquisaSatisfacao_token_key" ON "PesquisaSatisfacao"("token");
CREATE INDEX IF NOT EXISTS "PesquisaSatisfacao_empresaId_status_idx" ON "PesquisaSatisfacao"("empresaId", "status");
CREATE INDEX IF NOT EXISTS "PesquisaSatisfacao_clienteId_enviadaEm_idx" ON "PesquisaSatisfacao"("clienteId", "enviadaEm");
