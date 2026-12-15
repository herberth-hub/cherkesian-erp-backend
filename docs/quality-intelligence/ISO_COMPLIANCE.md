# MATRIZ DE REQUISITOS ISO 9001 — DIAGNÓSTICO DE LACUNAS (preliminar)

**Fase 1 · Entrega 5 de 12** · 15/12/2026

## 0. Antes de ler

- **Edição de referência:** ISO 9001:**2026** (6ª edição, publicada em 16/09/2026, substitui a 2015). Transição dos certificados 2015 até 30/09/2029. *Fontes secundárias (DNV, LRQA); o site da ISO não pôde ser lido pela ferramenta — conferir.* A versão **ABNT NBR ISO 9001** da nova edição **não foi confirmada**.
- **Texto normativo:** a missão exige usar o texto oficial e licenciado. **A empresa precisa adquirir a norma** (ISO ou ABNT). Por direito autoral, esta matriz traz **apenas números e títulos das cláusulas**, nunca o texto da norma. Os títulos de 6.1.1–6.1.3 e 10.2 divergem entre fontes → **conferir na norma comprada** antes da Fase 3.
- **O que a coluna "Situação" mede:** só o que **existe registrado no ERP/repositório hoje**. Não é auditoria do chão de fábrica. Por isso nenhuma linha diz "Conforme": implementação documental ≠ conformidade operacional (regra 17 da missão).
  - **SEM EVIDÊNCIA** — nada no sistema.
  - **EVIDÊNCIA PARCIAL** — há registro relacionado no ERP, insuficiente para o requisito.
  - **NÃO AVALIADO** — depende de entrevista/observação (Fase 2/3).
- **Resultado da auditoria:** todas as linhas = **Não auditado** (nenhuma auditoria interna realizada).
- **Prazo** = onda do roadmap (ver IMPLEMENTATION_ROADMAP.md).

---

## 1. Matriz

| ID | Cláusula (título) | Processo | Informação documentada / evidência necessária | O que existe hoje | Responsável | Situação | Lacuna | Ação corretiva proposta | Prazo |
|---|---|---|---|---|---|---|---|---|---|
| 4.1 | Contexto da organização (inclui consideração de mudança climática) | P16 | Análise de contexto (questões internas/externas) | Nada | Diretoria | SEM EVIDÊNCIA | Não há análise de contexto | Workshop com diretoria → registro no QI | Onda 1 |
| 4.2 | Partes interessadas | P16 | Lista de partes e requisitos pertinentes | Clientes/contratos no ERP (dados, não análise) | Diretoria + Qualidade | EVIDÊNCIA PARCIAL | Requisitos de partes (MTE, clientes de EPI, OCP) não mapeados | Matriz de partes interessadas | Onda 1 |
| 4.3 | Escopo do SGQ | P16 | Escopo documentado por empresa/CNPJ | Manual-padrão do SGQ cita escopo genérico (não preenchido) | Diretoria | SEM EVIDÊNCIA | Escopo e exclusões não definidos para as 3 empresas | Definir escopo (qual CNPJ certifica o quê) | Onda 1 |
| 4.4 | SGQ e seus processos | P01–P17 | Mapa de processos, interações, critérios, indicadores | ERP executa os processos; mapa preliminar em MAPA_PROCESSOS.md | Qualidade | EVIDÊNCIA PARCIAL | Critérios e indicadores por processo inexistentes | Validar mapa; donos e indicadores por processo | Onda 1 |
| 5.1.1 | Liderança e comprometimento (inclui cultura da qualidade e ética — novo em 2026) | Direção | Evidência de envolvimento da direção | Painel do Diretor (sem pilar qualidade) | Diretoria | NÃO AVALIADO | Sem registro de análise/decisões da direção sobre qualidade | Pilar Qualidade no painel; atas | Onda 5 |
| 5.1.2 | Foco no cliente | P01, P15 | Requisitos do cliente, satisfação | Pesquisa de satisfação (48), anomalias (1) | Comercial + Qualidade | EVIDÊNCIA PARCIAL | Requisitos do cliente não registrados de forma estruturada | Gate G1 (requisitos) | Onda 3 |
| 5.2 | Política da qualidade | P16 | Política documentada, comunicada | Campo no manual do SGQ (vazio) | Diretoria | SEM EVIDÊNCIA | Política não escrita/aprovada | Redigir com a diretoria → documento controlado | Onda 1 |
| 5.3 | Papéis, responsabilidades e autoridades | P16 | Organograma, RACI, autoridade de aprovação | Perfis de acesso do ERP (técnicos) | Diretoria | SEM EVIDÊNCIA | Sem Gestor da Qualidade nem RT FR designados | RACI com nomes + matriz de autoridade (APPROVAL_MATRIX.md) | Onda 1 |
| 6.1.1–6.1.3 | Riscos e oportunidades (subcláusulas novas em 2026 — conferir títulos) | P16 | Registro de riscos/oportunidades e ações | Nada | Qualidade + Diretoria | SEM EVIDÊNCIA | Não há gestão de riscos | Registro de riscos no QI (FR é risco alto) | Onda 2 |
| 6.2 | Objetivos da qualidade e planejamento | P16 | Objetivos mensuráveis com metas | Nada | Diretoria | SEM EVIDÊNCIA | Sem objetivos | Definir objetivos ligados aos indicadores | Onda 1 |
| 6.3 | Planejamento de mudanças | P03, P17 | Registro de mudanças com análise de impacto | Nada (mudanças de ficha sobrescrevem) | Engenharia + Qualidade | SEM EVIDÊNCIA | Alteração de ficha/material sem análise de impacto | Gestão de mudança no QI (obrigatória para FR) | Onda 2 |
| 7.1.1–7.1.3 | Recursos, pessoas, infraestrutura | Apoio | Plano de recursos e manutenção | RH (7 funcionários), sem cadastro de máquinas | Diretoria | NÃO AVALIADO | Sem cadastro de equipamentos/manutenção | Cadastro mínimo de máquinas críticas | Onda 4 |
| 7.1.4 | Ambiente para operação dos processos | Apoio | — | Nada | Diretoria | NÃO AVALIADO | — | Avaliar na Fase 2 | Onda 1 |
| 7.1.5 | Recursos de monitoramento e medição (calibração) | P05, P11 | Lista de instrumentos, calibração rastreável | **Não existe** | Qualidade | SEM EVIDÊNCIA | Fitas, réguas, balança de gramatura sem controle | Cadastro + plano de calibração | Onda 4 |
| 7.1.6 | Conhecimento organizacional | P16 | ITs, lições aprendidas | SGQ/Universidade (0 documentos) | Qualidade | SEM EVIDÊNCIA | Conhecimento na memória das pessoas | Popular ITs reais (com vídeo) | Onda 2 |
| 7.2 | Competência | Apoio | Requisitos de competência por cargo, registros de treinamento | Treino autodeclarado (0 registros); Funcionario sem vínculo com usuário | Qualidade + RH | SEM EVIDÊNCIA | Sem matriz de competência nem prova de treinamento | Matriz de competência + treinamento com avaliação | Onda 2 |
| 7.3 | Conscientização | Apoio | Evidência de comunicação de política/objetivos | Notificações com ciência obrigatória (existem) | Qualidade | EVIDÊNCIA PARCIAL | Política não existe para ser comunicada | Usar ciência obrigatória para política e ITs | Onda 2 |
| 7.4 | Comunicação | Apoio | Plano de comunicação | Telegram (grupo), notificações, e-mail | Qualidade | EVIDÊNCIA PARCIAL | Sem plano definido | Definir canais e o que vai por onde | Onda 3 |
| 7.5 | Informação documentada (criação, atualização, controle) | P16 | Controle de versão, aprovação, vigência, distribuição, retenção | SgqDoc com "revisão" sem histórico; edição sobrescreve | Qualidade | SEM EVIDÊNCIA | Sem controle documental | Repositório controlado (evoluir SGQ) | Onda 2 |
| 8.1 | Planejamento e controle operacionais | P06–P12 | Critérios de processo e aceitação | OP com fases e grades | PPCP | EVIDÊNCIA PARCIAL | Critérios de aceitação por etapa ausentes | Checklists por etapa (gates) | Onda 3 |
| 8.2 | Requisitos para produtos e serviços | P01, P02 | Análise crítica dos requisitos antes de aceitar o pedido | Orçamento/aprovação sem registro de análise | Comercial | EVIDÊNCIA PARCIAL | Análise crítica não registrada; aprovador não gravado | Gate G1 + gravar aprovador | Onda 2 |
| 8.3 | Projeto e desenvolvimento | P03 | Entradas, controles, saídas, mudanças de projeto | Piloto + briefing 14 etapas + medidas OK/FORA | Engenharia | EVIDÊNCIA PARCIAL | Validação só no front; aprovação sem autor/data | Gate G2 no backend + aprovação formal | Onda 2 |
| 8.4 | Controle de processos, produtos e serviços providos externamente | P04, P05, P08 | Critérios de avaliação/seleção/monitoramento de fornecedores e facções | Cadastro de fornecedor/facção, sem avaliação | Compras + Qualidade | SEM EVIDÊNCIA | Sem homologação, IQF, inspeção de recebimento | Avaliação de fornecedores + G3 + G5 | Onda 3 |
| 8.5.1 | Controle de produção | P06–P10 | Condições controladas, ITs disponíveis | OP, fases, setor por usuário | PPCP | EVIDÊNCIA PARCIAL | ITs inexistentes no posto | ITs com QR no posto | Onda 2 |
| 8.5.2 | Identificação e rastreabilidade | P05–P12 | Identificação única e rastreio quando requerido | Lote de tecido → kit → OP; peça etiquetada; KitEvento | PPCP | EVIDÊNCIA PARCIAL | Peça → OP só por texto; 22 lotes vs 77 NFs | `opId`/`kitId` na peça; lote obrigatório no recebimento | Onda 4 |
| 8.5.3 | Propriedade de clientes ou provedores externos | P08 | Controle de material do cliente/facção | Remessa/retorno de industrialização (NF), comodato | PPCP | EVIDÊNCIA PARCIAL | Sem registro de dano/perda de propriedade de terceiro | Registrar ocorrências no retorno | Onda 3 |
| 8.5.4 | Preservação | P11, P12 | Embalagem, armazenamento | Endereçamento, caixa/fardo, plano de embalagem | Expedição | EVIDÊNCIA PARCIAL | Sem critério de preservação documentado | IT de embalagem/armazenagem | Onda 2 |
| 8.5.5 | Atividades pós-entrega | P15 | Garantia, reclamação, retorno | Pesquisa, anomalia | Comercial | EVIDÊNCIA PARCIAL | Reclamação não alimenta ação corretiva | Anomalia → NC (G8) | Onda 2 |
| 8.5.6 | Controle de mudanças (produção) | P06–P10 | Registro e análise de mudanças | Nada | PPCP + Qualidade | SEM EVIDÊNCIA | — | Gestão de mudança (mesmo motor do 6.3) | Onda 2 |
| 8.6 | Liberação de produtos e serviços | P11 | Evidência de conformidade e de quem liberou | 1ª/2ª linha com autor/data; trava de etiqueta | Inspeção | EVIDÊNCIA PARCIAL | Sem plano de inspeção nem liberação formal | Gate G6 com liberação registrada | Onda 3 |
| 8.7 | Controle de saídas não conformes | P11, P15 | Identificação, segregação, disposição | Quarentena (sem autor na resolução), 2ª linha | Qualidade | EVIDÊNCIA PARCIAL | Disposição não registrada com autor | NC com disposição obrigatória | Onda 2 |
| 9.1.1 | Monitoramento, medição, análise e avaliação | Apoio | O que medir, como, quando | Painel do Diretor (sem qualidade) | Qualidade | SEM EVIDÊNCIA | Sem indicadores de qualidade com metodologia | Indicadores (INDICADORES no roadmap) | Onda 5 |
| 9.1.2 | Satisfação do cliente | P15 | Monitoramento da percepção do cliente | Pesquisa NPS (48 respostas) | Comercial | EVIDÊNCIA PARCIAL | Sem análise periódica | Indicador mensal + análise crítica | Onda 5 |
| 9.1.3 | Análise e avaliação | Apoio | Análise de dados | Nada formal | Qualidade | SEM EVIDÊNCIA | — | Relatório mensal do QI | Onda 5 |
| 9.2 | Auditoria interna | Apoio | Programa, critérios, auditores, relatórios | **Não existe** | Qualidade | SEM EVIDÊNCIA | — | Programa anual + módulo de auditoria | Onda 6 |
| 9.3 | Análise crítica pela direção | Direção | Entradas/saídas definidas, atas | **Não existe** | Diretoria | SEM EVIDÊNCIA | — | Pauta-padrão gerada pelo QI + ata | Onda 6 |
| 10.1 | Melhoria contínua (absorve a antiga 10.3) | Todos | Evidência de melhoria | Nada formal | Diretoria | SEM EVIDÊNCIA | — | Ações de melhoria registradas | Onda 6 |
| 10.2 | Não conformidade e ação corretiva (conferir título) | Todos | Registro de NC, causa, ação, eficácia | Anomalia (sem causa raiz nem eficácia) | Qualidade | EVIDÊNCIA PARCIAL | Sem NC/CAPA formal | Módulo NC/CAPA | Onda 2 |

**Contagem preliminar:** 38 linhas · SEM EVIDÊNCIA 18 · EVIDÊNCIA PARCIAL 17 · NÃO AVALIADO 3 · Conforme 0 (por definição desta fase).

---

## 2. Documentos e registros a controlar (lista mínima, a criar com base na operação real)

| Tipo | Itens | Situação |
|---|---|---|
| Política e objetivos | Política da qualidade; objetivos por empresa | A redigir **com a diretoria** |
| Manual / escopo | Escopo por CNPJ | A definir |
| Procedimentos | Controle de documentos; NC/CAPA; auditoria interna; análise crítica; avaliação de fornecedores; inspeção de recebimento; inspeção final; controle de mudanças; calibração; rastreabilidade; tratamento de reclamação; **controle de produtos FR** | Nenhum existe no sistema |
| Instruções de trabalho | Uma por operação crítica (CAD, corte, costura FR, etiquetagem, inspeção, embalagem) | Nenhuma no sistema |
| Formulários / registros | Checklists dos gates, relatório de inspeção, NC, ata de análise crítica, matriz de competência, lista de instrumentos | A gerar pelo QI (registros nascem no sistema) |

**Regra:** nenhum documento será criado "para preencher a matriz". Cada documento nasce de entrevista com o dono do processo e é aprovado por ele e pela Qualidade (regra 7 da missão).
