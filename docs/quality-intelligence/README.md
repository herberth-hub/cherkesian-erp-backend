# HC QUALITY — QUALITY INTELLIGENCE · Fase 1 (Diagnóstico)

Pacote da **primeira entrega obrigatória** da missão. Levantamento de 15/12/2026, somente leitura: **nenhum dado do ERP foi alterado e nenhuma linha de código do QI foi escrita.** Aguarda validação da diretoria.

| # | Entrega | Arquivo |
|---|---|---|
| 1 | Diagnóstico do ERP (arquitetura, integração, lacunas, riscos, estratégia, plano) | [DIAGNOSTICO_TECNICO_ERP.md](DIAGNOSTICO_TECNICO_ERP.md) |
| 2 | Mapa de processos | [MAPA_PROCESSOS.md](MAPA_PROCESSOS.md) §2 |
| 3 | Fluxograma operacional + gates | [MAPA_PROCESSOS.md](MAPA_PROCESSOS.md) §3 |
| 4 | Matriz RACI | [MAPA_PROCESSOS.md](MAPA_PROCESSOS.md) §4 |
| 5 | Matriz de requisitos ISO 9001:2026 | [ISO_COMPLIANCE.md](ISO_COMPLIANCE.md) |
| 6 | Diagnóstico FR / CA | [FR_COMPLIANCE.md](FR_COMPLIANCE.md) |
| 7 | Arquitetura técnica | [ARCHITECTURE.md](ARCHITECTURE.md) + [ADR-001](adr/ADR-001-qi-dentro-do-erp.md) |
| 8 | Modelo de dados | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) |
| 9 | Plano de integração | [ERP_INTEGRATION.md](ERP_INTEGRATION.md) |
| 10 | Matriz de aprovações | [APPROVAL_MATRIX.md](APPROVAL_MATRIX.md) |
| 11 | Cronograma (14 fases) | [IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md) |
| 12 | Custos de infraestrutura e APIs | [ORCAMENTO_INFRAESTRUTURA.md](ORCAMENTO_INFRAESTRUTURA.md) |

## Principais achados

1. O ERP cobre o fluxo inteiro do pedido, mas **não tem** NC/CAPA, auditoria interna, inspeção, avaliação de fornecedor, calibração, competência nem controle documental. O SGQ existe e está **vazio** (0 documentos).
2. **FR/CA:** nenhum material FR cadastrado; CA só em texto livre. **Dois produtos de produção própria trazem CA da DORI** (41.739 e 41.740) — verificar titularidade; a NR-6 (6.9.4) proíbe ceder o uso do CA.
3. **Regulamento mudou:** a **Portaria Consolidada MTE nº 2/2026** (DOU 27/11/2026) agora regula o CA e revogou a parte de EPI da Portaria 672/2021. Nova NR-10 vale a partir de 01/06/2027.
4. **ISO 9001:2026** publicada em 16/09/2026; certificados 2015 valem até 30/09/2029 (fontes secundárias — conferir).
5. Matriz ISO preliminar: 38 requisitos — **18 sem evidência, 17 com evidência parcial, 3 não avaliados, 0 conformes** (nenhum marcado conforme sem auditoria).

## Decisões da diretoria (M0) — 15/12/2026

| # | Decisão pedida | Resposta | Situação |
|---|---|---|---|
| 1 | ADR-001: QI dentro do ERP | **Aprovado** | ADR-001 ACEITO |
| 2 | Servidor fora do plano gratuito (Starter, ~US$ 7/mês) | **Confirmado** | Troca de plano feita pelo próprio diretor no painel do Render (pagamento não é feito pelo Claude) |
| 3 | Nome oficial e CNPJ de cada empresa | HC Quality Corporate Professional Workwear & Health 45.704.956/0001-02 · Yerevan Confecções Ltda 60.996.521/0001-72 · Cherkesian Têxtil Ltda 37.094.787/0001-08 | CNPJs conferem com o ERP; nome da HC no ERP diverge (ver DIAGNOSTICO §3) |
| 4 | Gestor da Qualidade, RT FR, auditor interno, donos de processo | **"Serão os robôs"**; assinante humano = **Herberth Cherkesian** | Robôs executam; Herberth assina e libera o que exige pessoa (APPROVAL_MATRIX §1.1) |
| 5 | CAs 41.739/41.740 (DORI) e modelos com CA próprio | CAs da DORI **não serão usados**; a linha FR será **revenda da Ideal Work, com o CA dela, como distribuidor** | Regras FR-15…FR-18 em FR_COMPLIANCE §4; CA próprio fica para o M3 |
| 6 | Compra da ISO 9001:2026 e das normas FR | **Autorizado** | Compra feita pelo diretor (lista em IMPLEMENTATION_ROADMAP §Normas) |
