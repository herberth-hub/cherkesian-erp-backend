# ADR-001 — Quality Intelligence como módulos do ERP (e não sistema separado)

- **Status:** ACEITO — aprovado pela diretoria em 15/12/2026 (opção A)
- **Data:** 15/12/2026
- **Decisores:** Diretoria executiva

## Contexto

A missão pede um sistema de qualidade, auditoria e compliance que leia os dados do ERP, seja multiempresa, tenha bot no Telegram, dashboard, trilha imutável e bloqueios operacionais. Também proíbe duplicar funcionalidades e criar cadastros paralelos.

Fatos do diagnóstico:
1. O ERP **não tem API de integração** (a API só-leitura do CFO foi especificada e está parada).
2. Os modelos centrais **não têm `atualizadoEm`** → não dá para sincronizar por mudança.
3. Bloqueios (ex.: não concluir OP sem inspeção) **precisam acontecer dentro do fluxo do ERP**, no backend — um sistema externo só conseguiria alertar, não barrar.
4. O ERP já tem embriões de qualidade (SGQ, anomalias, quarentena, trava de etiqueta, KitEvento) e a infraestrutura de Telegram com vínculo de login.
5. Existe um precedente de satélite só-leitura (CFO), útil para análise, mas que não bloqueia nada.

## Opções

| | A. Módulos no ERP (mesmo banco, tabelas próprias) | B. Sistema separado + API de integração | C. Sistema separado lendo o banco direto |
|---|---|---|---|
| Duplicação de cadastros | Nenhuma | Cópia de filial/produto/material/OP/lote/usuário | Nenhuma, mas acoplado ao schema |
| Bloqueios operacionais | Nativos (no backend) | Exigem chamadas síncronas do ERP para o QI | Impossíveis |
| Esforço inicial | Menor | Maior (API + sync + 2º deploy) | Médio |
| Custo de infraestrutura | 1 serviço | 2 serviços + 2º banco | 2 serviços |
| Risco de afetar o ERP | Médio (mitigado: só tabelas novas, testes, CI) | Baixo | Baixo para escrita, alto para quebra silenciosa |
| Login / permissões | Reaproveita | Duplica ou federa | Duplica |
| Telegram | Reaproveita `src/equipe` | Novo bot ou integração | Novo bot |

## Decisão proposta

**Opção A.** Criar `src/qualidade/*` dentro do ERP com:
- tabelas novas, prefixadas, **somente de inclusão** para eventos e evidências;
- leitura dos cadastros mestres por FK (sem cópia);
- área de acesso `qualidade` e perfis próprios no RBAC existente;
- persona "Qualidade" na equipe virtual do Telegram;
- alterações em fluxos existentes **apenas aditivas** (gravar aprovador/data, ganchos de bloqueio), cada uma com teste e ADR curto.

Os indicadores pesados e relatórios de auditoria podem, no futuro, ser lidos pelo padrão satélite (como o CFO) sem mudar esta decisão.

## Consequências

- (+) Nenhum cadastro paralelo; bloqueios reais; um só login; custo menor.
- (+) Aproveita SGQ, anomalias, kits, expedição e Telegram já em produção.
- (−) O ERP cresce; exige disciplina de módulo (arquivos de tela separados do `index.html`, testes obrigatórios por módulo).
- (−) Uma falha do QI pode afetar o ERP → bloqueios entram atrás de chave de configuração por empresa (liga/desliga) e em modo "só alerta" antes de virar "bloqueia".
- Pré-requisito: sair do plano gratuito de hospedagem (rotinas agendadas não podem dormir).
