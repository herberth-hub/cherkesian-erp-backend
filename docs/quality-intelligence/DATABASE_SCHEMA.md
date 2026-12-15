# MODELO DE DADOS — QUALITY INTELLIGENCE (proposta)

**Fase 1 · Entrega 8 de 12** · 15/12/2026
**Status:** proposta para validação na Fase 4. **Nenhuma migration foi criada.** Todas as tabelas são novas; nenhuma tabela existente é renomeada ou apagada.

## 1. Convenções

- Prefixo `Qi` nos modelos Prisma (tabelas `"Qi..."`).
- Todo modelo tem `empresaId` e `filialId` (FK reais para `Empresa`/`Filial`), `criadoEm`, `criadoPorId` (FK `Usuario`).
- Tabelas de **evento e evidência são só de inclusão** (o serviço não expõe update/delete; um teste garante isso).
- Referências ao ERP por FK real quando o modelo existe (`Pedido`, `OP`, `Kit`, `LoteTecido`, `Produto`, `Material`, `Fornecedor`, `Expedicao`, `NotaFiscal`, `Anomalia`, `SgqDoc`).
- Como o ERP faz exclusão física, cada evento guarda um **snapshot JSON** do objeto auditado no momento.

## 2. Entidades

```mermaid
erDiagram
  QiAuditoria ||--o{ QiAuditoriaEtapa : tem
  QiAuditoriaEtapa ||--o{ QiChecklistResposta : responde
  QiChecklistModelo ||--o{ QiChecklistItem : define
  QiAuditoriaEtapa ||--o{ QiEvento : gera
  QiEvento ||--o{ QiEvidencia : anexa
  QiNaoConformidade ||--o{ QiAcao : planeja
  QiNaoConformidade ||--o{ QiEvento : gera
  QiAprovacao }o--|| QiEvento : registra
  QiDocumento ||--o{ QiDocumentoVersao : versiona
  QiDocumentoVersao ||--o{ QiCiencia : distribui
  QiRequisitoIso ||--o{ QiRequisitoEvidencia : comprova
  QiFamiliaFr ||--o{ QiFamiliaFrProduto : agrupa
  QiFamiliaFr ||--o{ QiCertificado : certifica
  QiCertificado ||--o{ QiCa : origina
  QiFamiliaFr ||--o{ QiMudanca : altera
```

| Modelo | Campos principais | Observação |
|---|---|---|
| **QiAuditoria** | `pedidoId`, `status` (em_andamento/conforme/nao_conforme/bloqueada), `iniciadaEm`, `encerradaEm` | Uma por pedido; nasce na aprovação do orçamento |
| **QiAuditoriaEtapa** | `auditoriaId`, `etapa` (enum das 15 etapas: COMERCIAL…PÓS-VENDA), `filialExecutoraId`, `status`, `gate` (G1–G8), `modoGate` (desligado/alerta/bloqueia) | Registra qual empresa executou a etapa |
| **QiChecklistModelo / QiChecklistItem** | `etapa`, `versao`, `vigenteDesde`; item: `texto`, `tipoResposta` (sim/não/medida/foto), `critico`, `exigeEvidencia`, `clausulaIso`, `regraFr` | Versionado; nunca editado após uso |
| **QiChecklistResposta** | `etapaId`, `itemId`, `valor`, `conforme`, `respondidoPorId`, `canal` (tela/telegram) | Só inclusão |
| **QiEvento** | `entidade`, `entidadeId`, `tipo`, `origem` (regra/pessoa/ia), `dados` (JSON), `snapshot` (JSON), `hashAnterior`, `hash`, `ip`, `canal` | Trilha imutável com hash encadeado |
| **QiEvidencia** | `eventoId`, `arquivoRef` (R2 `arq:`), `sha256`, `mime`, `tamanho`, `capturadaEm`, `dispositivo`, `geo` (opcional) | Foto/vídeo/PDF/laudo |
| **QiNaoConformidade** | `numero` (NC-AAAA-NNNN), `origem` (anomalia/inspeção/auditoria/telegram/fornecedor), `anomaliaId?`, `pedidoId?`, `opId?`, `kitId?`, `loteTecidoId?`, `fornecedorId?`, `gravidade`, `status` (aberta→contenção→análise→ação→verificação→encerrada), `causaRaiz`, `metodo` (5 porquês/Ishikawa), `prazo`, `responsavelId` | Vincula ao objeto real |
| **QiAcao** | `ncId`, `tipo` (contenção/corretiva/preventiva/melhoria), `descricao`, `responsavelId`, `prazo`, `concluidaEm`, `eficaz` (sim/não/pendente), `verificadaPorId` | Verificação de eficácia obrigatória para fechar |
| **QiAprovacao** | `objeto` (tipo+id), `etapa`, `papelExigido`, `decisao` (aprovado/reprovado/condicional), `justificativa`, `aprovadorId`, `aprovadoEm`, `canal`, `codigoConfirmacao?` | Uma por objeto+etapa+papel |
| **QiDocumento / QiDocumentoVersao** | código, tipo, título, dono; versão: `numero`, `conteudo`/`arquivoRef`, `status` (rascunho/em_aprovação/vigente/obsoleto), `aprovadoPorId`, `vigenciaInicio`, `motivoRevisao` | Evolução do `SgqDoc` (migrar os registros, sem apagar o original) |
| **QiCiencia** | `versaoId`, `usuarioId`, `cienteEm`, `avaliacao?` (nota da prova) | Substitui o "Concluí" autodeclarado quando houver avaliação |
| **QiRequisitoIso / QiRequisitoEvidencia** | `edicao` (2026), `clausula`, `titulo`, `processo`, `situacao`, `lacuna`, `acaoId?`; evidência: `tipo`, `ref` | Matriz viva (ISO_COMPLIANCE.md vira dados) |
| **QiFamiliaFr / QiFamiliaFrProduto** | `codigo`, `finalidade`, `norma`, `categoria`, `modeloCertificacao`, `titularFilialId`, `materialCriticoId`, `fabricanteTecidoId`, `construcao` (JSON: costura, camadas, refletivo, forro); vínculo com `Produto` | Regra FR-04/FR-05 |
| **QiCertificado** | `familiaId`, `tipo` (conformidade OCP / relatório de ensaio / certificado de matéria-prima), `emissor`, `acreditacao`, `numero`, `emitidoEm`, `validoAte`, `arquivoRef`, `resultado` (ex.: ATPV/EBT) | FR-03/FR-06/FR-07 |
| **QiCa** | `familiaId`, `numero`, `titularCnpj`, `situacao` (válido/vencido/suspenso/cancelado), `validoAte`, `consultadoEm`, `consultadoPorId`, `comprovanteRef` | Consulta ao CAEPI registrada manualmente (sem integração inventada) |
| **QiMudanca** | `objeto`, `descricao`, `classificacao` (alteração de CA / novo produto / nova família / sem impacto), `analiseImpacto`, `aprovacoes` | FR-05/FR-11; ISO 6.3 |
| **QiInspecao** | `tipo` (recebimento/processo/retorno_faccao/final), `loteTecidoId?`/`kitId?`/`opId?`, `amostra`, `aceitos`, `rejeitados`, `defeitos` (JSON por tipo), `resultado`, `inspetorId` | Alimenta gates G3/G5/G6 |
| **QiFornecedorAvaliacao** | `fornecedorId`, `periodo`, `criterios` (JSON), `nota`, `status` (homologado/condicional/bloqueado) | ISO 8.4 |
| **QiInstrumento / QiCalibracao** | código, tipo, local; calibração: data, certificado, validade | ISO 7.1.5 |
| **QiIndicador / QiIndicadorValor** | `codigo`, `formula` (texto), `versaoFormula`, `meta`; valor: `periodo`, `filialId`, `valor`, `numerador`, `denominador` | Percentual só com metodologia publicada |
| **QiParametro** | `chave`, `valor`, `versao`, `vigenteDesde`, `alteradoPorId` | Parâmetros do motor de regras (ex.: antecedência de alerta de CA) |

## 3. Alterações aditivas propostas no ERP (cada uma com ADR curto)

| # | Alteração | Motivo |
|---|---|---|
| E-1 | `Pedido.aprovadoPorId`, `aprovadoEm` | Aprovação auditável (ISO 8.2) |
| E-2 | `Piloto.aprovadoPorId`, `aprovadoEm` | Aprovação auditável (ISO 8.3) |
| E-3 | `UnidadeEstoque.opId`, `kitId` (opcionais) | Rastreio peça → OP sem depender de texto |
| E-4 | `Usuario.filiaisPermitidas Int[]` | Segregação por empresa |
| E-5 | `Funcionario.usuarioId` (opcional) | Competência ligada a quem opera |
| E-6 | Proibir exclusão de Pedido/OP/Kit/Lote/Peça com vínculo de qualidade | Integridade da trilha |
