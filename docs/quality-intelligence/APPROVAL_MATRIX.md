# MATRIZ DE APROVAÇÕES E ALÇADAS

**Fase 1 · Entrega 10 de 12** · 15/12/2026
Papéis por **cargo**; os nomes serão indicados pela diretoria. Papéis marcados com * ainda não existem no ERP.

## 1. Papéis propostos

| Papel | Quem (a definir) | Perfil ERP atual mais próximo |
|---|---|---|
| Diretoria | Diretor executivo / sócios | `total` |
| Gestor da Qualidade* | Robô (executa) · Herberth Cherkesian (assina) | nenhum |
| Inspetor da Qualidade* | Robô (executa) · Herberth Cherkesian (libera) | `producao`/`chao` |
| Responsável Técnico FR* | Robô (executa) · Herberth Cherkesian (assina) | nenhum |
| Auditor interno* | Robô (conduz) · Herberth Cherkesian (aprova programa e relatório) | nenhum |
| PPCP | — | `producao` |
| Comercial | — | `comercial`/`vendedor` |
| Compras | — | `total` (hoje) |
| Expedição | — | `expedicao` |

### 1.1 Decisão M0-4 (15/12/2026): "serão os robôs"

A diretoria decidiu que os papéis da qualidade serão exercidos pela equipe virtual (robôs). O que isso cobre e o que não cobre:

| Pode ser do robô | Precisa de uma pessoa identificada |
|---|---|
| Registrar evidências, cobrar pendências, montar checklists e relatórios | Assinatura final de toda linha marcada "Não" na coluna Telegram e de toda linha com **Diretoria** |
| Abrir NC, propor causa raiz e ação, acompanhar prazos | Encerrar NC crítica, liberar exceção a bloqueio, concessão de material |
| Conduzir auditoria interna (roteiro, amostragem, relatório) | Aprovar o programa de auditoria e a análise crítica (alta direção, cláusulas 5.1/5.3/9.3) |
| Conferir CA, certificado e marcação de produto FR | Pedir, alterar ou renovar CA (o titular responde legalmente — NR-6) e liberar produto FR |

Motivos: a missão proíbe aprovar decisões críticas automaticamente; a regra de segregação (§3.1) impede que o mesmo agente registre e aprove; o auditor do organismo certificador e o MTE vão pedir uma pessoa com autoridade. **Decidido em 15/12/2026:** os robôs executam todos os papéis. **Herberth Cherkesian** (Diretoria) é o assinante humano de toda decisão que exige uma pessoa: Gestor da Qualidade, RT FR, liberação de produto FR, exceções e encerramento de NC crítica. Vale até que a empresa designe outra pessoa.

Consequência para a regra de segregação (§3.1): se o próprio Herberth registrar uma evidência, quem aprova essa etapa é a assinatura dele com segunda conferência do robô. O sistema deve sinalizar esses casos como "autoaprovação" no relatório de auditoria, porque não há uma segunda pessoa.

## 2. Matriz

| Decisão | Aprova | Segunda assinatura | Pode ser pelo Telegram? | Regra que não se dispensa |
|---|---|---|---|---|
| Aprovar orçamento com requisito técnico especial (FR, norma, CA exigido) | Comercial | Gestor da Qualidade (+ RT FR se FR) | Sim, com código | G1 preenchido |
| Liberar piloto | Engenharia | Gestor da Qualidade (+ RT FR se FR) | Sim, com código | Medidas dentro da tolerância |
| Homologar fornecedor / facção | Compras | Gestor da Qualidade (+ RT FR se material FR) | Não | Avaliação registrada |
| Aceitar lote de tecido com desvio (concessão) | Gestor da Qualidade | Diretoria se material FR | Não | **Material FR fora do certificado: proibido aceitar** |
| Liberar produto acabado (inspeção final) | Inspetor | Gestor da Qualidade se houve NC | Sim | Inspeção registrada |
| Liberar produto FR | Inspetor | **RT FR** | Sim, com código | CA válido do titular correto, marcação conferida |
| Disposição de produto não conforme (retrabalho/2ª linha/sucata) | Gestor da Qualidade | Diretoria se valor > alçada a definir | Sim | Registro de disposição |
| Encerrar NC comum | Gestor da Qualidade | — | Sim | Eficácia verificada |
| Encerrar NC crítica / reclamação de cliente | Gestor da Qualidade | **Diretoria** | Não | Eficácia verificada + comunicação ao cliente |
| Mudança em produto FR (tecido, fornecedor do tecido, forro, refletivo) | RT FR | **Diretoria** | Não | Análise de impacto (FR-05) |
| Aprovar documento controlado | Dono do processo | Gestor da Qualidade | Não | Versão anterior vira obsoleta |
| Passar um gate de "alerta" para "bloqueia" | Gestor da Qualidade | **Diretoria** | Não | 30 dias de observação |
| Liberar exceção a um bloqueio | **Diretoria** | Gestor da Qualidade | Não | Justificativa + prazo + NC aberta automaticamente |
| Pedir/alterar/renovar CA | RT FR | **Diretoria** | Não | Checklist FR-02/FR-03 |
| Programa anual de auditoria / análise crítica | Gestor da Qualidade | **Diretoria** | Não | — |

## 3. Regras gerais

1. **Segregação:** quem registrou a evidência não aprova a mesma etapa.
2. **Sem aprovação genérica:** cada aprovação refere-se a um objeto, uma etapa e um papel.
3. **Registro completo:** identidade, data/hora, IP/canal, justificativa (obrigatória em reprovação, concessão e exceção).
4. **Prazo e escalonamento:** aprovação parada além do prazo (a definir) sobe para o nível acima e notifica no Telegram.
5. **Ausência:** delegação só com registro de período e delegado, feita pela diretoria.
