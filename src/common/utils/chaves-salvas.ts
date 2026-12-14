/**
 * Chaves de serviços externos coladas pelo administrador na tela do ERP
 * (Equipe virtual › Voz da equipe). Ficam cifradas no banco (EquipeRobo,
 * persona "chave:NOME") e são carregadas aqui, em memória, na subida do
 * servidor e a cada Salvar. Valem mais que a variável do Render.
 */
const salvas = new Map<string, string>();

export function chaveSalva(nome: string): string {
  return salvas.get(nome) ?? '';
}

export function definirChaveSalva(nome: string, valor: string | null) {
  if (valor && valor.trim()) salvas.set(nome, valor.trim());
  else salvas.delete(nome);
}

/** Chave efetiva: a colada na tela, senão a do ambiente. */
export function chaveOuEnv(nome: string): string {
  return (salvas.get(nome) || process.env[nome] || '').trim();
}
