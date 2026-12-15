# CRONOGRAMA DE IMPLANTAÇÃO — 14 FASES

**Fase 1 · Entrega 11 de 12** · 15/12/2026
Prazos em **semanas a partir da aprovação da diretoria** (não em datas), porque dependem das decisões pendentes e da disponibilidade das pessoas. Estimativas de desenvolvimento, sujeitas a revisão ao fim de cada fase.

| Fase | Nome | Onda | Entregável | Depende de | Duração estimada |
|---|---|---|---|---|---|
| 1 | Diagnóstico | 0 | Este pacote (12 entregas) | — | **concluída (rascunho)** |
| 2 | Mapeamento real dos processos | 1 | Mapa validado no chão, RACI com nomes, papel de cada empresa | Diretoria indica responsáveis | 2 semanas |
| 3 | Matriz ISO preenchida | 1 | Matriz com evidências reais, política e objetivos aprovados | Norma ISO 9001:2026 adquirida | 2 semanas (paralelo à 2) |
| 4 | Modelo de dados aprovado | 1 | DATABASE_SCHEMA validado + ADRs E-1…E-6 | ADR-001 decidido | 1 semana |
| 5 | Núcleo (eventos, evidências, NC/CAPA, aprovações) | 2 | Módulo `src/qualidade` com testes | Fase 4; hospedagem paga | 4 semanas |
| 6 | Telegram da Qualidade | 3 | Persona Qualidade com evidência no R2 e aprovação por código | Fase 5; token do robô | 2 semanas |
| 7 | Dashboard da diretoria | 5 | Pilar Qualidade no Painel do Diretor com drill | Fase 12 (indicadores) | 2 semanas |
| 8 | Auditoria do pedido por etapa | 3 | Checklists versionados, gates G1–G8 em modo alerta | Fase 5 | 3 semanas |
| 9 | Motor de aprovações | 2 | Matriz de alçadas operando, escalonamento | Fase 5 | 2 semanas (paralelo) |
| 10 | Rastreabilidade de lote | 4 | Lote → kit → OP → peça → NF → cliente; E-3 | Fase 8 | 2 semanas |
| 11 | FR / CA | 4 | Famílias, certificados, CAs, regras FR-01…FR-14, bloqueios | Fase 10; RT FR designado | 3 semanas |
| 12 | Indicadores com metodologia | 5 | Fichas de indicador (fórmula, fonte, versão) + cálculo | Fases 8–11 com dados | 2 semanas |
| 13 | Auditorias internas simuladas | 6 | Programa, 1º ciclo completo, relatório | Auditor interno designado | 4 semanas |
| 14 | Preparação para certificação | 6 | Análise crítica pela direção, plano de correção, escolha do organismo certificador | Fase 13 | 4 semanas |

**Caminho crítico estimado:** ~6 meses de desenvolvimento + ciclo de operação real. A ISO exige registros de funcionamento por um período antes da auditoria de certificação; esse prazo **não** depende do sistema e deve ser combinado com o organismo certificador.

## Marcos de decisão da diretoria

| Marco | Quando | Decisão |
|---|---|---|
| M0 | 15/12/2026 — **concluído** | ADR-001 aprovado; hospedagem paga confirmada; nomes/CNPJs informados; responsáveis = robôs, com Herberth Cherkesian como assinante humano; normas autorizadas; **CAs DORI sem resposta** |
| M1 | Fim da Onda 1 | Aprovar mapa, matriz ISO e modelo de dados → libera desenvolvimento |
| M2 | Fim da Onda 3 | Quais gates passam a bloquear, por filial |
| M3 | Fim da Onda 4 | Quais modelos terão CA próprio e qual CNPJ titular |
| M4 | Fim da Onda 6 | Contratar organismo certificador |

## Normas

Compra autorizada pela diretoria em 15/12/2026 (M0-6). A compra é feita pelo diretor; o Claude não faz pagamentos. Na hora de comprar, confira a edição vigente no catálogo.

| Norma | Para quê | Onde |
|---|---|---|
| ISO 9001:2026 — a versão ABNT NBR ISO 9001:2026, se já houver tradução; senão, o original da ISO | Matriz ISO (Fase 3), texto oficial das cláusulas | abntcatalogo.com.br / iso.org |
| ABNT NBR ISO 11612 | Vestimenta contra calor e chama | abntcatalogo.com.br |
| ABNT NBR IEC 61482-2 | Vestimenta contra arco elétrico | abntcatalogo.com.br |
| IEC 61482-1-1 (método B — ensaio da vestimenta) | Ensaio por família para o CA de arco | abntcatalogo.com.br / IEC |
| ABNT NBR 16623 | Fogo repentino (manequim) | abntcatalogo.com.br |
| ABNT NBR ISO 13688 (requisitos gerais de vestimenta de proteção) — conferir se é referência obrigatória das três acima | Marcação, tamanhos, requisitos gerais | abntcatalogo.com.br |

Gratuitas, já baixadas no levantamento: NR-6, NR-10 (atual e a nova, que vale a partir de 01/06/2027) e a Portaria Consolidada MTE nº 2/2026.
