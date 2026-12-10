-- Perfil `motorista`: enxerga só as entregas despachadas como "MOTORISTA DA EMPRESA"
-- e sobe a foto do canhoto pelo celular. Idempotente.
ALTER TYPE "Acesso" ADD VALUE IF NOT EXISTS 'motorista';
