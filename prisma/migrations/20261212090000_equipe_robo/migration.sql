-- Tokens dos robôs da equipe virtual colados na tela do ERP (cifrados).
CREATE TABLE IF NOT EXISTS "EquipeRobo" (
    "id" SERIAL NOT NULL,
    "empresaId" INTEGER NOT NULL,
    "persona" TEXT NOT NULL,
    "tokenCifrado" TEXT NOT NULL,
    "username" TEXT,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    "atualizadoPor" TEXT,
    CONSTRAINT "EquipeRobo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "EquipeRobo_empresaId_persona_key" ON "EquipeRobo"("empresaId", "persona");
