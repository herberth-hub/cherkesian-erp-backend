# MAPA DE PROCESSOS, FLUXOGRAMA E MATRIZ DE RESPONSABILIDADES

**Fase 1 · Entregas 2, 3 e 4 de 12** · 15/12/2026
Base: como o ERP registra a operação hoje (rotas, status e campos reais). **Este mapa ainda precisa ser validado no chão de fábrica** (Fase 2): nomes de responsáveis e a divisão real entre as três empresas não estão no sistema e não foram presumidos.

---

## 1. Papel de cada empresa (como aparece no ERP)

| Empresa | Filial ERP | O que o ERP mostra | A confirmar na Fase 2 |
|---|---|---|---|
| CHERKESIAN TÊXTIL | 1 | Emissora de pedidos/NF; tecido e malha | Se é também fabricante de tecido ou só comercial |
| HC QUALITY | 3 | Emissora de pedidos/NF; marca de uniformes profissionais; produtos FR | Quem projeta, quem fabrica e quem será titular de CA |
| YEREVAN CONFECÇÕES | 5 | Emissora de pedidos/NF; confecção; BIDs (ex.: Einstein) | Quais etapas fabris ficam na Yerevan |

Processos compartilhados (cadastros, estoque, facções) são **um só** no ERP. A missão permite compartilhamento "somente quando houver vínculo formal e rastreabilidade": o QI vai registrar, em cada auditoria, **qual filial é dona do pedido e qual executou cada etapa**.

---

## 2. Macroprocessos (mapa SIPOC resumido)

| # | Processo | Entradas | Saídas | Registro no ERP hoje | Controle de qualidade hoje |
|---|---|---|---|---|---|
| P01 | Comercial / requisitos do cliente | Cotação, edital, BID, contrato | Orçamento (Pedido `etapa=orcamento`) | Pedido, Contrato, Lead | Nenhum checklist de requisito |
| P02 | Orçamento e aprovação | Orçamento | Pedido aprovado | `POST /pedidos/:id/aprovar` | Aprovador/data **não gravados** |
| P03 | Engenharia / desenvolvimento (piloto) | Pedido com produto novo | Piloto aprovada, ficha técnica, medidas | Piloto (briefing 14 etapas), ProdutoMedida | Medidas OK/FORA só no front; aprovação sem autor |
| P04 | Compras | Necessidade de material | OC enviada/recebida | OrdemCompra | Sem avaliação de fornecedor |
| P05 | Recebimento | NF do fornecedor, rolos | Material em estoque, lote de tecido | NotaEntrada, LoteTecido, UnidadeEstoque | **Sem inspeção de recebimento** |
| P06 | CAD / risco e corte | OP, ficha, material | Kits cortados por tamanho | OP (Risco CAD, Corte), Kit, romaneio de rolos | Rolos bipados (rastreio); sem inspeção de corte |
| P07 | PPCP | Pedidos aprovados | OPs, programação, cobranças | OP, painel PCP, equipe virtual (Paty) | Diagnóstico de gaps operacionais |
| P08 | Costura (interna ou facção) | Kit expedido | Kit retornado | Kit (em_faccao → retornado), NF remessa/retorno | Contagem de faltas; **sem registro de defeito** |
| P09 | Acabamento | Peças costuradas | Peças acabadas | Fases da OP | Nenhum |
| P10 | Etiquetagem / rotulagem | Corte registrado | Etiqueta de composição | EtiquetaComposicao (trava na conclusão) | Trava ativa (0 registros até hoje) |
| P11 | Inspeção final | Peças acabadas | Peças 1ª linha / 2ª linha / quarentena | UnidadeEstoque.qualidade/defeito/quarentena | Existe para peça; sem plano de amostragem |
| P12 | Expedição | Pedido pronto | Volumes conferidos e despachados | Expedicao (conferência, master, canal homologado) | Conferência anti-excedente com autor/data |
| P13 | Entrega | Volume despachado | Canhoto | Expedicao.canhotoImg (motorista) | Foto do canhoto |
| P14 | Faturamento | Expedição | NF-e | NotaFiscal (Focus) | Confirmação humana "EMITIR NF" no Telegram |
| P15 | Pós-venda | Entrega | Pesquisa, reclamação | PesquisaSatisfacao, Anomalia | NPS + tratativa; anomalia com linha do tempo |
| P16 | Gestão do SGQ (apoio) | Política, objetivos, normas | Documentos controlados, treinamentos, auditorias | SgqDoc/SgqProgresso (vazios) | Sem controle documental formal |
| P17 | Conformidade FR/CA (apoio) | Normas, laudos, certificados | Produto FR liberado / CA | Só texto na descrição | **Inexistente** |

---

## 3. Fluxograma operacional (fluxo único da missão × ERP)

```mermaid
flowchart TD
  A[CLIENTE] --> B[COMERCIAL<br/>Lead / Contrato]
  B --> C[ORÇAMENTO<br/>Pedido etapa=orcamento]
  C -->|aprovar| D{Produto novo?}
  D -->|sim| E[ENGENHARIA<br/>Piloto + briefing 14 etapas]
  E -->|piloto aprovada| F
  D -->|não| F{Material disponível?}
  F -->|não| G[COMPRAS<br/>OC]
  G --> H[RECEBIMENTO<br/>NF entrada + LoteTecido]
  H --> F
  F -->|sim| I[PPCP<br/>OP a_iniciar]
  I --> J[CAD / CORTE<br/>Kit por tamanho + rolos bipados]
  J --> K[ETIQUETA DE COMPOSIÇÃO<br/>obrigação nasce no corte]
  J --> L[COSTURA<br/>interna ou facção: remessa/retorno]
  L --> M[ACABAMENTO]
  M --> N[INSPEÇÃO<br/>1ª/2ª linha, defeito, quarentena]
  K --> O
  N --> O[CONCLUSÃO DA OP<br/>trava: etiquetas impressas]
  O --> P[EXPEDIÇÃO<br/>conferência + master + canal homologado]
  P --> Q[NF-e]
  Q --> R[ENTREGA<br/>canhoto]
  R --> S[PÓS-VENDA<br/>pesquisa / anomalia]

  classDef gap fill:#fde2e2,stroke:#c0392b;
  class H,L,M,N gap;
```
Em vermelho: etapas **sem controle de qualidade registrado** hoje (recebimento sem inspeção, facção sem registro de defeito, acabamento sem checklist, inspeção sem plano de amostragem).

### Pontos de controle propostos (QI) — "portões" (gates)

| Gate | Onde | Regra objetiva (motor de regras) | Bloqueia |
|---|---|---|---|
| G1 | Orçamento → aprovado | Requisitos do cliente registrados (especificação, norma, quantidade, prazo); se produto FR: norma/CA exigidos identificados | Aprovação do pedido |
| G2 | Piloto → liberada | Medidas dentro da tolerância **no backend**; aprovação com identidade/data; para FR: material e família compatíveis | Geração de OP |
| G3 | Recebimento → estoque | Inspeção de recebimento registrada (amostra, gramatura, composição, largura, defeitos); para FR: certificado do lote do tecido | Uso do lote no corte |
| G4 | Corte | Lote de tecido aprovado; para FR: mesmo tecido/fabricante da família certificada | Expedição do kit |
| G5 | Retorno de facção | Contagem + **inspeção** (defeitos por tipo) | Conferência do kit |
| G6 | Conclusão da OP | Etiquetas impressas (já existe) + inspeção final + marcação FR (fabricante, lote, CA) quando aplicável | Entrada no estoque como 1ª linha |
| G7 | Expedição | Sem NC crítica aberta no pedido/lote; conferência completa (já existe) | Despacho |
| G8 | Pós-venda | Reclamação vira NC com prazo de análise | — |

Nenhum gate dispensa outro por "aprovação genérica" (regra da missão, item 9).

---

## 4. Matriz de responsabilidades (RACI) — **por cargo**

R = executa · A = responde/aprova · C = consultado · I = informado.
**Os nomes das pessoas devem ser indicados pela diretoria** (decisão 4 do diagnóstico). Cargos abaixo seguem os setores e perfis do ERP.

| Processo / atividade | Diretoria | Gestor da Qualidade* | Comercial | Engenharia/Modelagem | Compras | Almoxarifado | CAD/Corte | PPCP | Costura/Facção | Acabamento | Inspeção | Expedição | Responsável Técnico FR* |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Registrar requisitos do cliente | I | C | **R/A** | C | | | | I | | | | | C (FR) |
| Aprovar orçamento | A (exceções) | I | **R** | C | | | | I | | | | | C (FR) |
| Desenvolver e aprovar piloto | I | **A** | C | **R** | | | | C | | | C | | **A** (FR) |
| Avaliar/aprovar fornecedor | A (estratégicos) | **A** | | C | **R** | | | | | | | | **A** (material FR) |
| Inspeção de recebimento | | A | | | I | **R** | | | | | C | | C (FR) |
| Programar produção (OP) | I | I | | | | | | **R/A** | | | | | |
| Corte e kits | | I | | | | | **R** | A | | | | | |
| Costura (facção) e retorno | | C | | | | | | A | **R** | | C | | |
| Acabamento | | I | | | | | | A | | **R** | | | |
| Inspeção final / liberação | I | **A** | | | | | | I | | | **R** | | **A** (FR) |
| Expedição e entrega | | I | I | | | | | I | | | | **R/A** | |
| Tratar reclamação / NC | I | **A** | R (cliente) | C | C | C | C | C | C | C | **R** | C | C |
| Encerrar NC crítica | **A** | R | | | | | | | | | | | C |
| Controle de documentos | A (política) | **R/A** | C | C | C | C | C | C | C | C | C | C | C |
| Auditoria interna | I | **A** | C | C | C | C | C | C | C | C | C | C | C |
| Análise crítica pela direção | **R/A** | R | C | C | C | | | C | | | | | C |
| CA: obter / alterar / renovar | **A** | C | I | C | C | | | | | | | | **R** |

\* Cargos que **não existem como perfil no ERP** hoje: *Gestor da Qualidade* e *Responsável Técnico FR*. A designação formal deles é pré-requisito do módulo de aprovações.
