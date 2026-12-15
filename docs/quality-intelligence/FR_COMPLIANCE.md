# DIAGNÓSTICO FR / CA — FR COMPLIANCE INTELLIGENCE

**Fase 1 · Entrega 6 de 12** · 15/12/2026
**Aviso:** este documento organiza requisitos regulatórios para orientar o sistema. **Não é parecer jurídico nem substitui o Organismo de Certificação (OCP).** Antes de qualquer pedido de CA, validar com o OCP escolhido e com o texto publicado no DOU.

---

## 1. Enquadramento regulatório vigente (verificado em 15/12/2026)

| Instrumento | Situação | O que importa para a HC QUALITY | Confiança |
|---|---|---|---|
| **NR-6** (texto da Portaria MTP 2.175/2022; última alteração Portaria MTE 57, de 16/01/2025) | Vigente | Define fabricante e importador (6.2.1.1/6.2.1.2); vender só com CA, manual em português e marcações (6.8.1); marcação indelével com fabricante, lote e nº do CA (6.9.3); **proibido ceder o uso do CA a outro fabricante/importador (6.9.4)** | Confirmado (PDF oficial gov.br) |
| **Portaria Consolidada MTE nº 2, de 26/11/2026** (DOU 27/11/2026, Ed. 223-D, Seção 1, p. 14) | Vigente desde a publicação | Regula **avaliação técnica, emissão, renovação e alteração de CA** (Cap. II, arts. 7–17), comercialização e marcações (arts. 18–20); Anexo III (RGCEPI) com **Anexo F — vestimentas**; **revoga** a parte de EPI da Portaria MTP 672/2021 e outras | Confirmado (texto no gov.br) — **conferir a versão do DOU** antes de citar formalmente |
| **NR-10** vigente (Portaria SEPRT 915/2019) | Vigente até 31/05/2027 | 10.2.9.2: vestimenta deve contemplar condutibilidade, inflamabilidade e influências eletromagnéticas | Confirmado |
| **Nova NR-10** (Portaria MTE nº 737, de 29/05/2026) | **Vigente a partir de 01/06/2027** | EPI contra arco escolhido pelo Anexo IV (categorias 1–4 = ATPV/EBT mínimos de 4 / 8 / 25 / 40 cal/cm²), "observado o disposto na NR-6" → **exige CA** | Confirmado |
| Portaria MTP 672/2021 (procedimentos de CA) | **Revogada na parte de EPI** | Não citar mais como base de CA | Confirmado |

## 2. Normas técnicas por finalidade de proteção (conforme a Consolidada 2/2026)

| Finalidade | Norma exigida | Categoria do EPI | Modelo de certificação | Observação |
|---|---|---|---|---|
| Calor e chamas (pequenas chamas, calor de contato/convectivo/radiante, metais fundidos) | **ABNT NBR ISO 11612** | II | 4 | |
| Soldagem | ISO 11611 | II | 4 | |
| **Arco elétrico** (camisa, calça, macacão) | **ABNT NBR IEC 61482-2**; ensaio da vestimenta pela IEC 61482-1-1 **método B**, por família | III | **1b (por lote) ou 5** | ATPV/EBT do material pelo método A consta do certificado |
| **Fogo repentino** (flash fire) | **ABNT NBR 16623** com **manequim instrumentado** no modelo final, por família | III | **1b ou 5** | |
| Capuz/balaclava contra arco | ASTM F1959 + F2621 + F1506 | III | — | |

Normas citadas no mercado mas **não previstas na portaria para camisa/calça/macacão**: ISO 14116, NFPA 2112, ISO 13506 (ASTM F1506 só para capuz/balaclava). O sistema não deve aceitá-las como base de CA dessas peças.

## 3. Regras que o sistema vai impor (derivadas do regulamento)

| # | Regra | Base | Tipo no QI |
|---|---|---|---|
| FR-01 | CA é **do fabricante/importador titular**. Produto fabricado pelo Grupo **não pode** usar CA de terceiro | NR-6 6.9.4; Consolidada art. 7º | Bloqueio |
| FR-02 | Quem pede CA precisa ter **fabricação ou importação de EPI no objeto social** | Consolidada art. 7º | Pré-requisito (checklist societário) |
| FR-03 | Avaliação é por **certificação de OCP acreditado pelo Inmetro** (não laudo avulso) para vestimentas do Anexo F | Consolidada arts. 5º, 6º, 9º; RGCEPI 6.8.1.1 | Pré-requisito |
| FR-04 | Certificação **por família** (mesmo tecido, costura, camadas, desenho, proteção). Cor, tamanho, fechamento e bolsos = variação dentro da família | Anexo F | Regra de cadastro |
| FR-05 | **Troca de tecido ou do fabricante do tecido = novo produto e nova certificação**. Faixa refletiva ou forro = nova família | Anexo F 4.1.1.1, 4.2.1.1, 4.2.1.2 | **Bloqueio + análise de impacto** |
| FR-06 | Certificado do fornecedor do tecido serve como **evidência da matéria-prima**, mas **não substitui** o ensaio da vestimenta pronta | Apêndices I e II, item 4.1.3 | Regra (não presumir) |
| FR-07 | Relatórios de ensaio de matéria-prima só valem com **até 2 anos** | Apêndices I/II | Alerta de vencimento |
| FR-08 | Validade do CA = validade do certificado, **máx. 5 anos** (modelos 4 e 5); modelo 1b vale só para o lote | Consolidada art. 16; Anexo F 6.1.4 | Alerta de vencimento |
| FR-09 | Manutenção: SGQ do fabricante auditado a cada **20 meses com ISO 9001 válida** ou **12 meses sem**; ensaios de arco ≥ a cada 20 meses | Anexo F 6.2.2.1 | Agenda + alerta |
| FR-10 | Renovação pedida **antes** do vencimento | Consolidada art. 12 | Alerta (antecedência a definir) |
| FR-11 | Alteração de CA só quando **não** mudam unidade fabril, material ou enquadramento | Consolidada art. 14 | Classificação da mudança |
| FR-12 | Marcação indelével, legível e visível: **fabricante/importador, lote, nº do CA** + marcações da norma; manual em português | NR-6 6.9.3; Consolidada arts. 18–19 | Bloqueio na conclusão da OP (gate G6) |
| FR-13 | Vender sem manual ou sem marcação → suspensão/cancelamento do CA | Consolidada art. 20 | Bloqueio na expedição (G7) |
| FR-14 | Vestimenta conjugada com proteção de olhos/face fica fora do Anexo F | Consolidada art. 47 | Regra de enquadramento |

**Impacto na ISO 9001:** no modelo 5, ter ISO 9001 válida reduz a frequência de auditoria do OCP (20 em vez de 12 meses) — os dois módulos se reforçam.

---

## 4. Situação atual dos produtos FR no ERP (15/12/2026)

| Código | Descrição (ERP) | Tipo | CA na descrição | Observação |
|---|---|---|---|---|
| PRD-CAM-0152 | Camisa polo M/L cinza retardante a chamas — DORI | **produção** | 41.739 | **Verificar titular no CAEPI.** Se o titular não for empresa do Grupo, produzir e vender com esse CA viola FR-01, salvo fabricação por encomenda do titular com a marca dele (a confirmar com o OCP/jurídico) |
| PRD-CAL-0039 | Calça cinza retardante a chamas — DORI | **produção** | 41.740 | Idem |
| PRD-CAM-0190 | Camisa FR antichamas NR-10 — Ideal Work | revenda | 46.003 | Revenda de produto do titular: coerente. Conferir validade no CAEPI |
| PRD-CAL-0052 | Calça FR antichamas NR-10 — Ideal Work | revenda | 46.002 | O PDF do CA no repositório está marcado como **versão antiga** → conferir validade e risco |

**Decisão M0-5 (15/12/2026):** os CAs 41.739/41.740 são de outro fornecedor (DORI), e a HC **não** vai usá-los. A linha FR passa a ser **revenda dos produtos da Ideal Work, com o CA da Ideal Work, como distribuidor** (PRD-CAM-0190 / PRD-CAL-0052). Nenhum produto FR de produção própria por enquanto; o roteiro da seção 7 fica para quando a diretoria decidir ter CA próprio (marco M3). PRD-CAM-0152 e PRD-CAL-0039 não têm nenhum pedido; o cadastro ainda diz "produção" e "CA DORI" — a retirada aguarda a decisão do diretor.

Regras para revender como distribuidor (entram no módulo como FR-15…FR-18):
- **FR-15** — Revender só a peça fabricada pela Ideal Work, com a marcação dela (fabricante, CA, lote). A HC não fabrica nem manda fabricar peça com o CA da Ideal Work (NR-6 6.9.4).
- **FR-16** — Antes de cada proposta e de cada expedição, conferir no CAEPI se o CA está válido e registrar a consulta (data, situação, validade). CA vencido ou suspenso bloqueia a venda.
- **FR-17** — Bordado, silk, patch ou qualquer alteração na peça FR só com **anuência por escrito da Ideal Work**, porque pode mudar o desempenho certificado.
- **FR-18** — Guardar, por lote vendido, a NF de compra da Ideal Work. A NF de venda é ligada a esse lote, para rastrear a peça até o fabricante.

Lacunas de dados para FR: **nenhum** material marcado como FR; 0 laudos, 0 certificados, 0 CAs estruturados; CA só em texto livre; tecido FR (88% algodão / 12% poliamida, conforme descrição) sem fabricante, artigo e lote vinculados.

## 5. Matriz por modelo de produto (campos obrigatórios — estrutura do módulo)

| Campo | Fonte | Obrigatório para |
|---|---|---|
| Código do produto, modelo, descrição | Produto (ERP) | Todos |
| Família de certificação | Novo (QI) | Liberação |
| Finalidade de proteção (calor/chama, fogo repentino, arco, soldagem) | Novo | Enquadramento |
| Norma técnica aplicável (lista fechada da seção 2) | Novo | Enquadramento |
| Categoria do EPI / modelo de certificação (4, 1b, 5) | Novo | Enquadramento |
| Fabricante titular / importador (CNPJ) | Filial ou fornecedor (ERP) | Regra FR-01 |
| Fornecedor do tecido, artigo, composição, gramatura | Material + Fornecedor (ERP) | FR-05 |
| Lotes do tecido usados | LoteTecido (ERP) | Rastreio |
| Certificados/relatórios de matéria-prima (com data de emissão) | Evidência (R2) | FR-06/FR-07 |
| Relatórios de ensaio da vestimenta, laboratório, acreditação | Evidência | FR-03 |
| OCP, nº do certificado de conformidade, validade | Novo | FR-03/FR-08 |
| Nº do CA, situação no CAEPI, validade, restrições | Novo (consulta manual registrada) | FR-08/FR-12 |
| ATPV/EBT (arco) | Certificado | NR-10 Anexo IV |
| Aviamentos e linhas críticos (BOM) | Consumo (ERP) | FR-05 |
| Histórico de alterações com análise de impacto | Eventos do QI | FR-05/FR-11 |

## 6. Bloqueios previstos (não contornáveis por aprovação genérica)

1. **Material crítico diferente do certificado** no corte (G4) → bloqueia o kit.
2. **CA ausente, vencido, suspenso ou de terceiro** em produto de produção própria → bloqueia a liberação (G6) e a expedição (G7).
3. **Marcação FR não confirmada** (fabricante, lote, CA) → bloqueia a conclusão da OP.
4. **Certificado de matéria-prima com mais de 2 anos** → alerta e bloqueia nova certificação/renovação.
5. Qualquer mudança em tecido/fabricante do tecido/forro/refletivo → abre **análise de impacto técnico** obrigatória com aprovação do RT FR **e** da diretoria.

## 7. Roteiro para CA próprio da HC QUALITY (preparação — não execução)

1. Diretoria define **quais modelos** terão CA próprio e **qual CNPJ** será o titular.
2. Conferir/ajustar **objeto social** (fabricação de EPI) — jurídico/contabilidade.
3. Escolher OCP acreditado e modelo de certificação (5 favorece produção contínua; exige SGQ auditado → sinergia com a ISO).
4. Definir famílias; congelar tecido + fabricante do tecido + costura + camadas por família.
5. Reunir evidências de matéria-prima (≤ 2 anos) e programar ensaios da vestimenta (arco: IEC 61482-1-1 método B; fogo repentino: NBR 16623 manequim).
6. Etiqueta/marcação com campo reservado para o nº do CA; manual em português.
7. Solicitar acesso ao sistema (e-mail `epi.sit@trabalho.gov.br`), petição via SEI/MTE com certificado ICP-Brasil.

**Pendências de confirmação:** texto do DOU da Consolidada 2/2026; se um mesmo CA pode cobrir várias famílias (perguntar ao OCP). (Titularidade dos CAs 41.739/41.740: resolvida em 15/12/2026 — são da DORI e não serão usados.)

## 8. Fontes

- Portaria Consolidada MTE nº 2/2026 (gov.br): https://www.gov.br/trabalho-e-emprego/pt-br/assuntos/legislacao/portarias-1/portarias-vigentes-3/copy_of_PortariaConsolidadaMTE2de2026formatada.pdf — citar a versão do DOU (https://www.in.gov.br)
- NR-6 vigente: https://www.gov.br/trabalho-e-emprego/pt-br/acesso-a-informacao/participacao-social/conselhos-e-orgaos-colegiados/comissao-tripartite-partitaria-permanente/normas-regulamentadora/normas-regulamentadoras-vigentes/nr-06-atualizada-2025-ii.pdf
- Portaria MTE nº 737/2026 (nova NR-10): https://www.gov.br/trabalho-e-emprego/pt-br/assuntos/inspecao-do-trabalho/seguranca-e-saude-no-trabalho/sst-portarias/2026-1/portaria-mte-no-737-nova-nr-10.pdf
- Serviço "Obter CA": https://www.gov.br/pt-br/servicos/obter-certificado-de-aprovacao-de-equipamento-de-protecao-individual-ca · Consulta: https://caepi.mte.gov.br
- Normas ABNT (NBR ISO 11612, NBR IEC 61482-2, NBR 16623): https://www.abntcatalogo.com.br (aquisição necessária)
