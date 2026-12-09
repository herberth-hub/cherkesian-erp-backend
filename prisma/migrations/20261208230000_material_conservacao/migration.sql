-- Símbolos de conservação do tecido (lavar/alvejar/secar/passar/limpeza), lidos da
-- etiqueta do fabricante. Guardados na ficha do tecido para a etiqueta de composição.
-- Só acrescenta uma coluna opcional; nada existente é alterado. Idempotente.
ALTER TABLE "Material" ADD COLUMN IF NOT EXISTS "conservacao" TEXT;
