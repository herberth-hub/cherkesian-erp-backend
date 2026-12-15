# DIAGNÓSTICO TÉCNICO DO ERP — HC QUALITY QUALITY INTELLIGENCE

**Fase 1 · Entrega 1 de 12** · Levantamento de 15/12/2026 · Somente leitura (nenhuma alteração no ERP)
Fontes: código do repositório `cherkesian-erp-backend` (branch `main`, commit `8b0f583`) e contagens de leitura no banco de produção (Neon).

> Convenção: **S:n** = `prisma/schema.prisma` linha n · **src/** = código do backend · **idx:n** = `public/index.html` linha n.

---

## 1. Resumo executivo

1. O Grupo já tem um ERP próprio, em produção, que **cobre o fluxo inteiro do pedido** (orçamento → piloto → compra → corte → facção → estoque → expedição → NF-e → financeiro) e já guarda boa parte dos dados que a qualidade precisa (lote de tecido, kit de corte, OP por tamanho, peça etiquetada, conferência de expedição, canhoto).
2. **Não existe hoje** nenhum dos pilares formais de um SGQ auditável: não conformidade/CAPA formal, auditoria interna, inspeção (recebimento, processo ou final), avaliação de fornecedor, calibração, registro de competência, controle de documentos com aprovação/vigência/histórico, e **nenhum cadastro estruturado de CA, laudo ou ensaio FR**.
3. Já existem embriões que **devem ser aproveitados, não duplicados**: SGQ/Universidade (manual + ITs, hoje vazio), Anomalias (reclamação de pedido com linha do tempo), 1ª/2ª linha e quarentena de peças, trava de etiqueta de composição, briefing de piloto com medidas OK/FORA, KitEvento, equipe virtual no Telegram.
4. **Recomendação de arquitetura (ADR-001, para decisão da diretoria):** construir o Quality Intelligence **como um conjunto de módulos dentro do próprio ERP** (mesmo banco, tabelas novas e próprias, só de inclusão), e **não** como um sistema separado com cadastros paralelos. Motivo principal: não há API de integração no ERP, e um sistema separado obrigaria a duplicar filial, produto, material, OP, lote e usuário — o que a própria missão proíbe.
5. **Pré-requisitos técnicos antes de qualquer automação:** sair do plano gratuito do Render (o servidor "dorme" e para auditorias e cobranças agendadas), fechar as lacunas de autoria/data nas aprovações já existentes e parar exclusões físicas nos registros que a qualidade vai referenciar.

---

## 2. Arquitetura atual

| Camada | Situação |
|---|---|
| Linguagem / framework | TypeScript · NestJS 10.4 · Node ≥ 20 |
| Banco | PostgreSQL 18 no **Neon** (pooled/pgbouncer) · ORM **Prisma 5.22** · 80 modelos · 113 migrations |
| Frontend | SPA única `public/index.html` (~20,5 mil linhas) + `portal.html` (portal do cliente) + `pesquisa.html` |
| Hospedagem | **Render, plano gratuito** (`render.yaml`, Oregon, deploy automático da `main`); domínio `portal.hcqualitycorp.com.br` |
| Arquivos | **Cloudflare R2** (S3-compatível) via `src/arquivos` com URL assinada; legado em base64 dentro do banco |
| Autenticação | JWT (access 15 min / refresh 7 dias), bloqueio por tentativas, horário comercial por usuário |
| Autorização | Perfis (`acesso`) + mapa de áreas `ACESSO_AREAS` (src/common/rbac/acesso.config.ts) espelhado no menu; `scripts/rbac-check.js` prova que menu e API batem; trava opcional por setor da OP (`setoresOp`) |
| Auditoria | `Log` automático de toda escrita (método + rota + usuário + IP), sem antes/depois |
| Testes / CI | Jest, 139 arquivos `*.spec.ts` (com mocks), CI no GitHub Actions: tipos + sintaxe do front + RBAC + testes a cada push |
| Agendamentos | `setInterval` dentro do processo web (cobrança 15 min, pós-venda 30 min, equipe 60 s, alertas diários) |
| IA | Anthropic (assistente do ERP e equipe virtual, `claude-haiku-4-5` com cache), OpenAI (voz e mockup) |

```mermaid
flowchart LR
  U[Usuários internos] -->|navegador| FE[index.html SPA]
  C[Clientes] -->|portal| PO[portal.html]
  TG[Telegram: equipe virtual] -->|webhook| API
  FE --> API[NestJS api/v1]
  PO --> API
  API --> DB[(Neon PostgreSQL)]
  API --> R2[(Cloudflare R2 anexos)]
  API --> FOCUS[Focus NF-e]
  API --> MLT[Mercado Livre / Tray]
  API --> BANK[Bancos: CNAB / Cora / Santander]
  API --> AI[Anthropic / OpenAI]
  API --> SMTP[E-mail]
  CFO[CFO: sistema satélite só-leitura] -.lê.-> DB
```

---

## 3. Multiempresa (situação real)

O ERP é **um tenant (`Empresa` id 1) com 3 filiais, uma por CNPJ emissor** (S:136):

| Filial (id) | Nome no ERP | Nome oficial informado pela diretoria (15/12/2026) | CNPJ (confere com o ERP) |
|---|---|---|---|
| 1 | CHERKESIAN TEXTIL | Cherkesian Têxtil Ltda | 37.094.787/0001-08 |
| 3 | HC QUALITY CORPORATE IMPORTACAO E EXPORTACAO LTDA | HC Quality Corporate Professional Workwear & Health | 45.704.956/0001-02 |
| 5 | YEREVAN CONFECÇÕES | Yerevan Confecções Ltda | 60.996.521/0001-72 |

- Carregam `filialId`: Pedido, OP, NotaFiscal, NotaEntrada, OrdemCompra, ContaReceber/Pagar, Contrato.
- **Não carregam** `filialId`: Usuário, Cliente, Fornecedor, Produto, Material, Piloto, Kit, LoteTecido, peça em estoque, Expedição, Anomalia, SGQ. Por desenho, cadastros e estoque são **compartilhados** entre as três empresas (S:132-135).
- **Não há restrição de acesso por filial**: o usuário e o token não têm filial.

**Implicação para a missão (item 3):** a segregação por empresa exigida precisa ser construída. Proposta: todo registro de qualidade nasce com `filialId` obrigatório (derivado do pedido/OP quando houver), e o usuário ganha uma lista de filiais permitidas. Os cadastros mestres continuam únicos (não criar cadastro paralelo).
Decisão M0-3 (15/12/2026): os documentos controlados usam os nomes oficiais da tabela acima. Os três CNPJs informados conferem com o cadastro de filiais do ERP. **Pendência:** o nome da HC no ERP (que sai nas notas) ainda é "HC QUALITY CORPORATE IMPORTACAO E EXPORTACAO LTDA". Se a razão social mudou na Receita, o cadastro da filial 3 precisa ser atualizado por quem cuida do fiscal — o QI não altera esse cadastro.

---

## 4. Usuários e permissões

- 21 usuários cadastrados; ativos por perfil: cliente 9 · total 4 · comercial 1 · contabilidade 1 · produção 1 · expedição 1 · motorista 1 · vendedor 1.
- Perfis existentes: `total, comercial, vendedor, producao, chao, expedicao, motorista, financeiro, contabilidade, consultoria, cliente` (S:13-27). **Não existe perfil nem área "qualidade".**
- `Funcionario` (RH, 7 cadastros) **não está ligado** a `Usuario` → hoje não dá para dizer "quem é o responsável treinado" de uma etapa.
- Telegram: 5 vínculos Telegram↔login ativos (equipe virtual).

---

## 5. Mapa de dados por domínio (o que a qualidade vai consumir)

| Domínio | Modelos | Volume (15/12/2026) | Uso pela qualidade |
|---|---|---|---|
| Clientes | Cliente, ClienteUnidade, Contrato | 143 · — · 9 | requisito do cliente, reclamações, pós-venda |
| Fornecedores / facções | Fornecedor (`faccao=true` = oficina), FaccaoServico | 129 · 0 | avaliação de fornecedor e facção |
| Produtos | Produto (ficha técnica), ProdutoMedida (tolerâncias), ProdutoCor, Consumo (BOM) | 354 · 74 · — · 91 | especificação, tolerância, BOM crítica FR |
| Materiais | Material (composição, gramatura, conservação), MovimentoMaterial | 795 (788 ativos) | material crítico, rastreio de tecido |
| Pedidos | Pedido (`etapa`), PedidoItem | 301 · 1.088 | auditoria do pedido ponta a ponta |
| Piloto | Piloto (briefing JSON com 14 etapas) | 212 | aprovação de protótipo, medidas |
| Produção | OP (status, fases, grades), EtiquetaComposicao | 325 · **0** | processo, etiqueta, rastreio |
| Rastreabilidade | LoteTecido → Kit → KitEvento; UnidadeEstoque (peça) | 22 · 200 · 992 · 27.620 | lote de tecido → corte → facção → peça |
| Compras | OrdemCompra, NotaEntrada | 88 · 77 | recebimento (sem inspeção hoje) |
| Expedição | Expedicao (conferência, canhoto) | 209 | inspeção final / entrega |
| Fiscal | NotaFiscal | 257 | remessa/retorno de facção, entrega |
| Reclamações | Anomalia, AnomaliaEvento | 1 · 6 | base para NC de cliente |
| Satisfação | PesquisaSatisfacao | 48 | indicador de cliente |
| SGQ | SgqDoc, SgqProgresso, `Empresa.sgqManual` | **0 · 0** | repositório de documentos (a evoluir) |
| Auditoria | Log, KitEvento, AnomaliaEvento | 60.509 · 992 · 6 | trilha |

Estados relevantes hoje:
- **Pedido por etapa:** concluído 168 · orçamento 52 · parcial 27 · produção 21 · expedição 11 · cancelado 10 · compra 5 · material 3 · estoque 2 · piloto 1 · aprovado 1.
- **OP por status:** concluído 155 · em produção 78 · a iniciar 57 · aguardando material 28 · cancelado 5 · em corte 2.

---

## 6. O que já existe de qualidade (aproveitar — não duplicar)

| Existe | Onde | Situação | Como entra no QI |
|---|---|---|---|
| Manual da Qualidade + ITs/POPs com QR de vídeo + treino gamificado | `src/sgq`, rota `sgq` | Funciona, **mas vazio** (0 documentos) e sem controle documental (sem aprovação, vigência ou histórico; "revisão" fica sempre 1). Treino é autodeclarado | Vira o **repositório de documentos controlados** (evoluir, não recriar) |
| Anomalias de pedido | `src/anomalias`, rota `anomalias` | Fluxo aberta→análise→ação→execução→resolvida com linha do tempo e anexos; só reclamação de pedido, sem causa raiz nem eficácia | Origem de **NC de cliente** no módulo NC/CAPA |
| 1ª/2ª linha, defeito, quarentena de peça | `src/estoque` | Funciona (8 defeitos fixos); quarentena sem autor/data na resolução | Origem de **NC interna** e de bloqueio de lote |
| Etiqueta de composição com trava na conclusão da OP | `src/ops` | Trava ativa, mas **0 etiquetas** registradas (OPs antigas passam); símbolos de conservação não impressos | Requisito legal de rotulagem → checklist |
| Briefing de piloto (14 etapas, medidas OK/FORA) | `public/briefing-schema.js`, `Piloto.briefing` | Só no front; aprovação sem autor/data; checklist não obriga nada | Etapa **ENGENHARIA** da auditoria do pedido |
| Kits + rastreabilidade (lote→kit→OP, eventos com IP) | `src/kits` | Funciona; retorno de facção conta faltas mas **não registra defeito** | Base do módulo **Rastreabilidade** |
| Conferência de expedição (anti-excedente, master, canhoto) | `src/expedicoes` | Funciona, com autor/data | Etapa **INSPEÇÃO FINAL / EXPEDIÇÃO** |
| Pesquisa de satisfação (NPS, nota de qualidade, tratativa) | `src/posvenda` | 48 respostas | Etapa **PÓS-VENDA** e indicador |
| Equipe virtual no Telegram (vínculo login, grupo, tarefas, cobrança, confirmação por código) | `src/equipe` | Em produção | **Interface Telegram** do QI (nova persona "Qualidade") |
| Diagnóstico de gaps operacionais (PCT) | `src/empresa` | 10 checagens só-leitura (nenhuma de produto) | Padrão para o **motor de regras** |
| Painel do Diretor com drill de causa raiz | `src/dashboard` | 5 pilares; **sem pilar Qualidade** | Ganha o pilar **Qualidade** |

---

## 7. Pontos de integração

Como o ERP **não tem API de integração** (a API só-leitura do CFO foi especificada mas está parada), os pontos de integração possíveis são:

| # | Ponto | Tipo | Uso |
|---|---|---|---|
| I-1 | **Módulo interno** (`src/qualidade/*`) chamando os serviços existentes | Em processo | Leitura de pedido/OP/kit/lote/peça; gatilhos de bloqueio |
| I-2 | Ganchos nos fluxos existentes: aprovar pedido, aprovar piloto, registrar corte, retornar kit, concluir OP, conferir/despachar expedição, lançar NF de entrada | Evento interno | Abrir auditoria/checklist, exigir evidência, aplicar bloqueio |
| I-3 | `ArquivosService` (R2) | Armazenamento | Evidências (foto, vídeo, PDF, laudo) |
| I-4 | `src/equipe` (webhook Telegram, vínculo login, grupo, tarefas, cobrança) | Telegram | Bot do QI como nova persona, mesma infraestrutura |
| I-5 | RBAC (`ACESSO_AREAS` + menu) | Permissão | Nova área `qualidade` e perfis |
| I-6 | Painel do Diretor (`/dashboard/indices`, `/drill`) | Leitura | Pilar Qualidade com drill |
| I-7 | `Log` + eventos próprios | Auditoria | Trilha imutável do QI |

Detalhes em **ERP_INTEGRATION.md**.

---

## 8. Lacunas de dados (medidas no banco em 15/12/2026)

| Lacuna | Medida | Impacto |
|---|---|---|
| Composição de material | 379 de 788 materiais ativos (48%) | Rotulagem e FR sem base |
| Gramatura de material | 171 de 788 (22%) | Especificação FR incompleta |
| Fornecedor do material | 561 de 788 (71%) | Rastreio de origem |
| Símbolos de conservação | 14 de 788 (2%) | Etiqueta incompleta |
| Composição de produto | 200 de 354 (56%) | Etiqueta de composição |
| Etiqueta de composição registrada | **0** | Trava existe, mas ainda sem uso real |
| Material marcado como FR | **0** (nenhum campo; nenhum texto) | Módulo FR sem ponto de partida |
| Produtos FR/NR-10 | 4 (identificados só pela descrição) | CA em texto livre |
| Documentos do SGQ | **0** | Não há procedimento documentado no sistema |
| Lotes de tecido rastreados | 22 (vs. 77 NFs de entrada) | Rastreio parcial |
| Peça → OP | Só por texto (`loteEntrada = "OP-<id>"`) | Rastreio frágil |
| Facção: serviço/preço | 0 registros | Avaliação de facção sem base |
| Funcionário ↔ usuário | Sem vínculo | Competência/treinamento não rastreável |
| Aprovador/data em aprovar pedido e piloto | Não gravado (só log genérico) | Aprovação não auditável |

### Alerta FR/CA (a verificar — não é conclusão)
Dois produtos de **produção própria** (`tipo = producao`) trazem CA de terceiro na descrição:
- `PRD-CAM-0152` — "CAMISA POLO M/L CINZA RETARDANTE A CHAMAS (CA 41.739) - DORI"
- `PRD-CAL-0039` — "CALÇA … RETARDANTE A CHAMAS (CA 41.740) - DORI"

A missão determina: *não presumir que um CA de terceiro pode ser utilizado pela HC QUALITY*. É preciso confirmar no CAEPI **quem é o titular** desses CAs e **em que condição** o Grupo fabrica esses itens (fabricação por encomenda do titular? produção própria?). Os dois itens de **revenda** da Ideal Work (`PRD-CAM-0190` CA 46.003 e `PRD-CAL-0052` CA 46.002) estão coerentes com revenda, mas o arquivo de CA da calça no repositório é de **versão antiga** — conferir validade. Detalhes em **FR_COMPLIANCE.md**.

---

## 9. Riscos técnicos

| # | Risco | Grau | Mitigação proposta |
|---|---|---|---|
| R-1 | **Render gratuito dorme**: auditorias agendadas, cobranças e alertas param; Telegram responde com atraso de até ~1 min | Alto | Plano pago (ver ORCAMENTO_INFRAESTRUTURA.md) antes da Fase 6 |
| R-2 | **Exclusão física** generalizada (73 pontos) — pedido, produto, material, peça, NF podem sumir | Alto | Registros do QI guardam "fotografia" (snapshot) do que auditaram; proibir excluir entidades com vínculo de qualidade |
| R-3 | `Log` sem antes/depois e sem empresa | Médio | QI tem trilha própria só-de-inclusão com hash encadeado |
| R-4 | Sem segregação por filial no usuário | Médio | Lista de filiais por usuário + filtro obrigatório nos endpoints do QI |
| R-5 | Falta de chaves estrangeiras (referências soltas) | Médio | Tabelas do QI com FK reais; validação de existência no serviço |
| R-6 | Agendadores em `setInterval` podem rodar duplicados em mais de uma instância | Médio | Trava por chave (padrão `EquipeMensagem.chave`) ou fila |
| R-7 | Scripts ad hoc gravam direto no banco, fora da auditoria | Médio | QI só aceita escrita pela API; documentar proibição |
| R-8 | Serviços e frontend muito grandes | Baixo/Médio | QI em módulos novos, telas novas em arquivo separado |
| R-9 | Base64 no banco já estourou cota do Neon | Médio | Evidências do QI **somente** no R2 |
| R-10 | Dependência de IA para decisões | Alto (regra da missão) | Motor de regras determinístico decide; IA só sugere, com origem registrada |

---

## 10. Estratégia de integração (resumo)

1. **Mesmo sistema, domínio próprio:** módulo `src/qualidade` com subdomínios (core, auditoria, NC/CAPA, aprovações, documentos, ISO, FR, rastreabilidade, indicadores). Tabelas novas com prefixo `qi_` (ou modelos `Qi*`). **Nenhuma tabela existente é renomeada ou apagada.**
2. **Leitura dos dados mestres no próprio banco**, nunca cópia.
3. **Alterações mínimas e aditivas no ERP**, cada uma com ADR e teste: (a) gravar aprovador/data em aprovar pedido e piloto; (b) ganchos de bloqueio onde a qualidade precisar barrar; (c) `opId`/`kitId` em peça (rastreio).
4. **Telegram**: nova persona "Qualidade" na infraestrutura da equipe virtual; evidências salvas no R2 e vinculadas.
5. **Bloqueios** implementados no backend (nunca só na tela), como já é feito na trava da etiqueta de composição.

---

## 11. Plano de implantação (resumo — detalhe em IMPLEMENTATION_ROADMAP.md)

| Onda | Fases da missão | Entrega |
|---|---|---|
| 0 | 1 | Este pacote de diagnóstico + decisões da diretoria |
| 1 | 2, 3, 4 | Processos mapeados com os responsáveis reais, matriz ISO preenchida com evidências reais, modelo de dados aprovado |
| 2 | 5, 9 | Núcleo: eventos imutáveis, NC/CAPA, motor de aprovação, área "qualidade" |
| 3 | 6, 8 | Telegram (persona Qualidade) + auditoria do pedido por etapa |
| 4 | 10, 11 | Rastreabilidade de lote + módulo FR/CA |
| 5 | 7, 12 | Dashboard da diretoria + indicadores com metodologia |
| 6 | 13, 14 | Auditorias internas simuladas e preparação para certificação |

---

## 12. Decisões pedidas à diretoria nesta fase

1. **ADR-001:** QI dentro do ERP (recomendado) ou sistema separado.
2. Autorizar **plano pago de hospedagem** antes do bot (R-1).
3. Confirmar **nome oficial e CNPJ** de cada empresa para os documentos controlados.
4. Indicar os **responsáveis reais** por setor (a matriz de responsabilidades está com cargos, não com nomes).
5. Esclarecer a situação dos **CAs 41.739 / 41.740 (DORI)** e da intenção da HC Quality de **obter CA próprio** (quais modelos).
6. Confirmar que a empresa **possui (ou vai adquirir) o texto licenciado** da ISO 9001 vigente e das normas técnicas FR — exigência da própria missão.
