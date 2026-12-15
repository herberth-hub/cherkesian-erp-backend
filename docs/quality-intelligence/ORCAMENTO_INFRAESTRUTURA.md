# ESTIMATIVA DE CUSTOS DE INFRAESTRUTURA E APIs

**Fase 1 · Entrega 12 de 12** · 15/12/2026
**Atenção:** valores de tabela pública consultados em dezembro/2026, em **dólar**, **sem impostos** (IOF/ISS sobre serviço no exterior) e **sujeitos a confirmação** na página de cada fornecedor antes de contratar. **Nenhuma contratação será feita sem autorização expressa do CEO.**

## 1. Itens

| Item | Situação hoje | Opção recomendada | Preço de referência | Observação |
|---|---|---|---|---|
| Servidor da aplicação (Render) | Plano **gratuito** (dorme) | Starter (512 MB) ou Standard (2 GB) | US$ 7/mês · US$ 25/mês | Starter resolve o "dormir"; Standard dá folga de memória para IA, PDFs e Telegram. **Recomendo começar no Starter** e medir |
| Banco de dados (Neon) | Em uso (pooled) | Manter | Cobrança por uso: armazenamento ≈ US$ 0,35/GB-mês; processamento US$ 0,106/CU-h (Launch) ou US$ 0,222/CU-h (Scale) | O QI acrescenta pouco volume (evidências vão para o R2). Conferir o plano atual na conta |
| Armazenamento de evidências (Cloudflare R2) | Em uso (bucket de anexos) | Manter | Cobrança por GB armazenado e operações; tem faixa gratuita | Fotos/vídeos de inspeção aumentam o volume — **medir após 1 mês** |
| IA — Anthropic | Em uso (`claude-haiku-4-5` com cache) | Manter Haiku para triagem/Telegram; modelo maior só para relatórios | Haiku 4.5: US$ 1 entrada / US$ 5 saída por milhão de tokens | Custo depende do volume de mensagens; estimar após piloto de 30 dias |
| Voz (transcrição/fala) | Em uso (Groq / OpenAI) | Manter | Por minuto/caractere | Opcional para o QI |
| Telegram | Gratuito | — | US$ 0 | Robô novo para a persona Qualidade |
| Normas técnicas | **Não possui** | ISO 9001:2026 + NBR ISO 11612, NBR IEC 61482-2, NBR 16623 (conforme o escopo FR) | Preço no catálogo ABNT/ISO | **Exigência da missão** (texto licenciado) |
| Organismo certificador (ISO) e OCP (CA) | — | Cotar na Fase 14 / Fase 11 | Sob cotação | Fora do escopo de software |
| Ensaios FR em laboratório acreditado | — | Cotar quando definidas as famílias | Sob cotação | Por família de produto |

## 2. Ordem de grandeza mensal do software (sem normas, certificação e ensaios)

| Cenário | Servidor | Banco | R2 | IA | Total aproximado |
|---|---|---|---|---|---|
| Mínimo (Starter) | US$ 7 | uso atual | uso atual | uso atual + QI | **US$ 7/mês + variação de uso** |
| Folgado (Standard) | US$ 25 | uso atual | uso atual | uso atual + QI | **US$ 25/mês + variação de uso** |

Não apresento valor fechado para banco, R2 e IA porque **dependem do uso real**, que só será conhecido no piloto. Proposta: 30 dias de piloto com medição e relatório de custo antes de qualquer ampliação.

## 3. Decisão pedida

Autorizar a mudança do servidor do plano gratuito para o **Starter** (US$ 7/mês, confirmar preço na contratação), pré-requisito das Fases 5 e 6.
