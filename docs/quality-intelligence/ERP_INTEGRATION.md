# PLANO DE INTEGRAÇÃO COM O ERP

**Fase 1 · Entrega 9 de 12** · 15/12/2026 · Pressupõe o ADR-001 (módulos no ERP).

## 1. Ganchos nos fluxos existentes

| Fluxo atual (arquivo) | Evento | Ação do QI | Gate | Modo inicial |
|---|---|---|---|---|
| Aprovar orçamento — `pedidos.service.ts` (`aprovar`) | pedido aprovado | Cria `QiAuditoria`; checklist de requisitos do cliente; grava aprovador (E-1) | G1 | alerta |
| Aprovar piloto — `pilotos.service.ts` (`aprovar`) | piloto aprovada | Valida medidas × tolerância no backend; exige aprovação Qualidade (+ RT FR se FR); grava aprovador (E-2) | G2 | alerta |
| Gerar OP — `pedidos.service.ts` (`gerarOp`) | OP criada | Liga OP à auditoria; para FR, vincula família | — | — |
| Lançar NF de entrada — `notas-entrada` / `LoteTecido` | material recebido | Abre inspeção de recebimento; lote fica "aguardando inspeção" | G3 | alerta |
| Registrar corte — `ops.service.ts` (`registrarCorte`) | kits cortados | Confere lote aprovado e, se FR, material = família | G4 | alerta |
| Retornar kit — `kits.service.ts` (`retornar`) | kit volta da facção | Abre inspeção de retorno (defeitos por tipo, não só faltas) | G5 | alerta |
| Concluir OP — `ops.service.ts` (`concluirParcial`) | peças concluídas | Exige inspeção final + marcação FR (fabricante, lote, CA) | G6 | **já bloqueia etiqueta**; demais em alerta |
| Qualidade da peça / quarentena — `estoque.service.ts` | 2ª linha / quarentena | Abre NC interna automaticamente; resolução da quarentena com autor | — | — |
| Despachar — `expedicoes.service.ts` | expedição | Bloqueia se NC crítica aberta no pedido/lote ou CA inválido | G7 | alerta |
| Anomalia — `anomalias.service.ts` | reclamação | Gera NC de cliente vinculada | G8 | — |
| Pesquisa — `posvenda` | nota baixa de qualidade | Gera NC de cliente | G8 | — |

Cada gate passa de **alerta** para **bloqueia** somente com aprovação da diretoria, por filial, após 30 dias de observação sem falso positivo relevante.

## 2. Leitura de dados (sem cópia)

O QI lê pelos serviços/Prisma do próprio ERP: `Filial`, `Usuario`, `Cliente`, `Fornecedor`, `Produto`, `ProdutoMedida`, `Material`, `Consumo`, `Pedido`, `PedidoItem`, `Piloto`, `OP`, `EtiquetaComposicao`, `LoteTecido`, `Kit`, `KitEvento`, `UnidadeEstoque`, `OrdemCompra`, `NotaEntrada`, `Expedicao`, `NotaFiscal`, `Anomalia`, `PesquisaSatisfacao`, `SgqDoc`.

## 3. Telegram (reaproveitando `src/equipe`)

| Item | Como |
|---|---|
| Persona | Nova persona "Qualidade" em `personas.ts`, robô próprio (token no ambiente, pelo nome da variável) |
| Identidade | Vínculo Telegram ↔ login já existente; permissões do login valem no bot |
| Evidência | Foto/vídeo/PDF baixados e **gravados no R2** com SHA-256 (hoje o bot não persiste anexos) |
| Ações | Registrar inspeção, abrir NC, anexar evidência, consultar status do pedido/lote, aprovar/reprovar etapa |
| Confirmação | Aprovação crítica exige código de confirmação lido da mensagem humana (padrão "EMITIR NF") |
| Cobrança | Tarefas e lembretes pela infraestrutura de `EquipeTarefa` |

## 4. Ordem de implantação técnica

1. Plano pago de hospedagem (rotinas e Telegram sem "dormir").
2. Alterações aditivas E-1 a E-6, uma por vez, com teste e deploy separado.
3. Núcleo do QI (eventos, evidências, aprovações, NC).
4. Gates em modo alerta.
5. Telegram da Qualidade.
6. Gates em modo bloqueio (decisão da diretoria por filial).

## 5. O que **não** será feito

- Integração automática com o CAEPI/MTE (não há API oficial confirmada): consulta manual registrada com comprovante.
- Integração com OCP ou laboratório: documentos entram como evidência anexada.
- Cópia de cadastros para outro banco.
