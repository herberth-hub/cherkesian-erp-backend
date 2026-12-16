/**
 * "Não espere eu cobrar pra dar a resposta" (Herberth, 15/12/2026).
 * O agente só trabalha enquanto responde: se a resposta termina com "vou gerar
 * agora", ninguém o chama de novo e o pedido morre até o dono cobrar. Quando a
 * resposta final PROMETE uma ação, o ciclo devolve uma vez para ele FAZER já.
 */
const PROMESSA = new RegExp([
  String.raw`\bvou (?:j[aá] )?(?:gerar|refazer|fazer|criar|mandar|enviar|verificar|conferir|consultar|buscar|procurar|preparar|montar|lan[cç]ar|ajustar|corrigir|levantar|analisar|calcular|abrir|providenciar|checar|olhar|ver)\b`,
  String.raw`\bj[aá] (?:te )?(?:mando|envio|volto|trago|retorno|aviso)\b`,
  String.raw`\bem (?:instantes|breve|alguns minutos)\b`,
  String.raw`\b(?:aguarde|aguarda|um momento|s[oó] um (?:minuto|instante)|daqui a pouco)\b`,
  String.raw`\bassim que (?:terminar|ficar pronto|eu (?:terminar|gerar|tiver))\b`,
  String.raw`\b(?:gerando|preparando|processando|verificando) (?:agora|aqui|já)\b`,
].join('|'), 'i');

export function prometeuSemFazer(texto: string): boolean {
  return PROMESSA.test(texto);
}

export const COBRANCA_INTERNA =
  'SISTEMA: a sua resposta promete fazer algo ("vou…", "já mando", "aguarde"), mas ela termina aqui e NINGUÉM vai te chamar de novo — o dono não quer ter de cobrar. ' +
  'FAÇA AGORA, nesta mesma resposta, com as ferramentas que você tem, e responda já com o resultado. ' +
  'Só se for impossível de verdade (falta algo que não está guardado, ferramenta indisponível, decisão que é do dono), diga exatamente o que falta e por quê — sem prometer.';

export const REGRA_RESPONSIVO =
  '- RESPONDA FAZENDO: nunca termine com "vou gerar", "já te mando", "aguarde" ou "em instantes" — você só trabalha enquanto responde; depois disso ninguém te chama e o pedido morre até alguém cobrar. Execute as ferramentas AGORA e entregue o resultado nesta resposta. Se faltar algo de verdade, diga exatamente o quê, sem prometer.';

/** Pede de novo foto/arquivo ("manda a foto", "preciso das imagens", "cadê o PDF"). */
const PEDE_DE_NOVO = /\b(?:mand[ae]|envi[ae]|reenvi[ae]|preciso d[aeo]s?|me passa|cad[êe]|tem as|voc[êe] tem)\b[^.?!\n]{0,60}\b(?:fotos?|imagens?|arquivos?|pdf|refer[êe]ncias?|print)\b/i;

export function pediuDeNovo(texto: string): boolean {
  return PEDE_DE_NOVO.test(texto);
}

export const REGRA_MEMORIA =
  '- MEMÓRIA DO ASSUNTO: enquanto o assunto não estiver resolvido, tudo o que já foi mandado ou dito nesta conversa continua valendo (fotos, arquivos, números, decisões, correções). NUNCA peça de novo o que já recebeu: releia a conversa e o que está guardado e siga de onde parou. Pergunte só o que realmente nunca foi dado.';
