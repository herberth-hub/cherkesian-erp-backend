# ARQUITETURA TÉCNICA — QUALITY INTELLIGENCE

**Fase 1 · Entrega 7 de 12** · 15/12/2026 · Depende da decisão do **ADR-001** (módulos dentro do ERP — proposto).

## 1. Visão geral

```mermaid
flowchart TB
  subgraph Interfaces
    WEB[Telas do ERP<br/>área Qualidade]
    TG[Telegram<br/>persona Qualidade]
    PAINEL[Painel do Diretor<br/>pilar Qualidade]
  end
  subgraph ERP[ERP NestJS — mesmo processo]
    subgraph QI[src/qualidade]
      CORE[core<br/>eventos imutáveis + evidências]
      REG[motor de regras<br/>determinístico]
      APR[motor de aprovações]
      AUD[auditoria do pedido<br/>por etapa]
      NC[NC / CAPA]
      DOC[documentos controlados<br/>evolui o SGQ]
      ISO[matriz ISO]
      FR[FR / CA]
      RAS[rastreabilidade]
      IND[indicadores]
      IA[assistente IA<br/>só sugere]
    end
    ERPMOD[módulos atuais<br/>pedidos, pilotos, ops, kits,<br/>estoque, expedições, anomalias]
  end
  DB[(Neon PostgreSQL)]
  R2[(Cloudflare R2<br/>evidências)]
  WEB --> QI
  TG --> QI
  PAINEL --> IND
  ERPMOD -- ganchos / gates --> REG
  REG --> APR
  QI --> DB
  CORE --> R2
  IA -. sugestões registradas .-> NC
```

## 2. Princípios

1. **Regras decidem, IA sugere.** Toda decisão de conformidade, bloqueio ou liberação vem do motor de regras (código + parâmetros versionados) ou de uma pessoa autorizada. A IA classifica, resume e sugere; a origem (`regra`, `pessoa`, `ia`) fica gravada em cada evento.
2. **Só inclusão.** Registros de qualidade não são editados nem apagados: correção = novo evento que referencia o anterior (com motivo). Exclusão silenciosa é proibida.
3. **Trilha à prova de adulteração.** Cada evento guarda `hash = SHA-256(evento anterior.hash + conteúdo)` por entidade auditada. Verificação periódica aponta quebra de cadeia.
4. **Evidência fora do banco.** Fotos, vídeos e PDFs no R2 com SHA-256 do arquivo, autor, data, origem (tela/Telegram), dispositivo quando houver. Nunca base64 no banco.
5. **Multiempresa obrigatório.** Todo registro do QI tem `empresaId` e `filialId`; usuário só vê as filiais permitidas.
6. **Bloqueio no backend.** Gates são verificados no serviço (como a trava atual da etiqueta de composição), nunca só na tela. Cada gate tem modo `desligado → alerta → bloqueia`, por filial.
7. **Sem aprovação genérica.** Cada aprovação é para um objeto e uma etapa; não existe "aprovar tudo".

## 3. Componentes

| Componente | Responsabilidade | Reaproveita |
|---|---|---|
| core | Eventos imutáveis, evidências, hash encadeado, snapshot do objeto auditado | `ArquivosService` (R2), `Log` |
| motor de regras | Avalia gates (G1–G8) e regras FR (FR-01…FR-14) a partir de parâmetros versionados | padrão do `diagnosticoGaps` |
| motor de aprovações | Fila por papel, alçada, prazo, escalonamento; registra identidade, data, IP, canal | `Notificacao`/`NotificacaoCiencia` |
| auditoria do pedido | Estado de conformidade por etapa do pedido (COMERCIAL → PÓS-VENDA) | Pedido, Piloto, OP, Kit, Expedição |
| NC / CAPA | Abertura (de anomalia, inspeção, auditoria, Telegram), contenção, causa raiz, ação, verificação de eficácia | `Anomalia` vira origem |
| documentos controlados | Versão, aprovação, vigência, distribuição com ciência, obsoletos | `SgqDoc`/`SgqProgresso` (evoluídos) |
| matriz ISO | Requisito → processo → evidência → situação → ação | — |
| FR / CA | Famílias, normas, certificados, CAs, validade, mudanças com impacto | Produto, Material, LoteTecido |
| rastreabilidade | Lote de tecido → kit → OP → peça → expedição → NF → cliente | Kits/KitEvento, UnidadeEstoque |
| indicadores | Cálculo com metodologia documentada e versão da fórmula | Painel do Diretor (`/dashboard/indices`, `/drill`) |
| Telegram | Persona "Qualidade": registrar evidência, abrir NC, pedir/dar aprovação, consultar status, cobranças | `src/equipe` (vínculo login, grupo, tarefas, confirmação por código) |
| assistente IA | Resumo de NC, sugestão de causa raiz, triagem de foto, preparação de auditoria | `src/agente` / Anthropic |

## 4. Segurança

- Autenticação e RBAC existentes; nova área `qualidade` e papéis: `qualidade_gestor`, `qualidade_inspetor`, `rt_fr`, `auditor_interno` (detalhe em APPROVAL_MATRIX.md).
- Segregação de funções: quem registra a evidência não aprova a mesma etapa.
- Ações críticas pelo Telegram exigem confirmação por código (mesmo padrão do "EMITIR NF").
- Nenhuma credencial em código, prompt ou log (variáveis de ambiente pelo nome).
- Retenção: registros de qualidade mantidos por prazo a definir pela diretoria (sugestão: ≥ 5 anos, cobrindo a validade máxima de CA).

## 5. Requisitos não funcionais

| Item | Meta |
|---|---|
| Disponibilidade | Servidor sem "dormir" (plano pago) antes do Telegram do QI |
| Rotinas agendadas | Com trava por chave (sem execução duplicada) |
| Testes | Todo serviço do QI com `*.spec.ts`; CI bloqueia merge com falha |
| Telas | Em arquivo próprio (não ampliar o `index.html` de 20 mil linhas) |
| Observabilidade | Falha de gate/regra gera log estruturado e alerta para a Qualidade |
