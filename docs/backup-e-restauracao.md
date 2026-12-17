# Backup e restauração (Neon)

O banco de produção do VerdeMais roda no **Neon** (Postgres 16, projeto `verdemais`).
O app não gera backups sozinho dentro do processo Node — a recuperação depende da
combinação de duas camadas:

1. **PITR do Neon (*point-in-time restore*):** permite voltar a qualquer segundo dentro
   da janela de retenção do plano atual.
2. **Backup lógico diário fora do Neon (`pg_dump`):** cobre desastres, bugs silenciosos
   ou erros de migration descobertos **depois** da janela de PITR.

> **Atenção — janela real verificada no Neon:** no plano atual (`free_v3`), a retenção
> configurada é de **6 horas (`history_retention_seconds = 21600`)**.
> Portanto, **não** é possível restaurar "um horário de ontem" pelo PITR do Neon enquanto
> essa retenção permanecer em 6 horas. Qualquer incidente percebido após 6 horas exige o
> dump diário externo abaixo ou upgrade de retenção no Neon.

---

## 1. Roteiro seguro de teste de restauração PITR (trimestral — sem tocar em produção)

O teste deve acontecer **exclusivamente em um branch descartável** e **nunca** deve
alterar `production`, promover a branch de teste nem mudar `DATABASE_URL` no Render.

### Pré-requisitos de segurança
- Nunca apontar `scripts/e2e.sh` para uma connection string do Neon.
- Ao subir o servidor local contra o branch descartável, **não** definir `RESEND_API_KEY`
  nem `ASAAS_API_KEY` (garante zero envio de e-mail ou chamada externa).
- Conferir visualmente que o `branch_id` e o host da connection string são do branch
  descartável e **diferentes** de `production`.

### Passo a passo validado
1. **Confirmar a janela de retenção atual:**
   - Em **Neon Console → Settings → Storage / History retention** (ou via API/MCP Neon),
     anotar `history_retention_seconds` (hoje `21600` = **6 horas**).
2. **Escolher um timestamp válido dentro da janela:**
   - Selecionar um ponto `T_restore` com folga segura dentro da retenção (ex.: **2 horas
     atrás** em UTC, `T0 - 2h`, nunca além de 6h no plano atual).
3. **Criar branch descartável via PITR:**
   - *Branches* → *Create branch* → origem `production` → **From a point in time** =
     `T_restore` → nome `qa-restore-AAAA-MM-DD-HHMM`.
4. **Validar integridade em modo somente leitura (sem expor dados pessoais):**
   - Conectar ao branch descartável (preferencialmente com `sslmode=verify-full` para
     validar também a cadeia TLS do Neon) e executar apenas consultas agregadas de leitura:
     - Conferir total de tabelas no schema `public` e se `schema_migrations` contém todas
       as migrations esperadas até `T_restore`;
     - Conferir contagens básicas das tabelas críticas (`users`, `despesas`, `receitas`,
       `cartoes`, `card_charges`, `recorrencias`, `financiamentos`, `recebimentos_parcelas`,
       `metas`, `orcamentos`);
     - Conferir integridade referencial (0 registros órfãos em `card_charges`, `despesas`,
       `receitas` e `cartoes`), presença da função `vm_data_valida` e tipos `numeric(14,2)`
       nas colunas monetárias.
5. **Validar subida da aplicação (opcional, leitura local):**
   ```bash
   DATABASE_URL="<string do branch descartável>" \
   ADMIN_PASSWORD="senha-local-temporaria" \
   SKIP_MIGRATIONS=1 \
   npm run dev
   ```
   - Verificar `GET /healthz` (`{"status":"ok","db":"up"}`) e conferir visualmente as telas
     principais sem alterar dados.
6. **Limpeza obrigatória:**
   - Encerrar o servidor local (se iniciado);
   - **Excluir o branch descartável** no Neon;
   - Listar os branches ativos do projeto e confirmar que apenas `production` permanece.

### Registro de validação real executada
| Data (UTC) | Timestamp restaurado (PITR) | Retenção Neon | RTO observado | Resultado de integridade | Limpeza |
|---|---|---|---|---|---|
| 2026-12-17 | `2026-12-16T23:30:00Z` (~2h antes) | 6h (`21600s`) | < 1 min | 76 tabelas, 22 migrations (`0021_saldo_sem_data.sql`), PG 16.16, `numeric(14,2)` e `vm_data_valida` ativos, 0 registros órfãos | Branch `qa-restore-20261217-0137` excluído; apenas `production` mantido |

---

## 2. Plano de backup diário complementar (obrigatório enquanto PITR = 6h)

Como 6 horas de PITR não protegem contra erros descobertos no dia seguinte, manter um
dump lógico **diário** fora do Neon é obrigatório:

### Comando de geração (`pg_dump` em formato custom)
```bash
pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="verdemais-$(date -u +%Y-%m-%d).dump" \
  "<DATABASE_URL_SOMENTE_LEITURA_OU_PRODUCAO>"
```

### Diretrizes operacionais recomendadas
- **Frequência:** diário (madrugada BRT, ex.: 03h00).
- **Automação:** workflow agendado (em repositório **privado**) ou rotina externa
  segura usando conexão TLS validada (`sslmode=verify-full`) e segredo isolado.
- **Armazenamento e criptografia:** gravar o `.dump` criptografado em repouso em storage
  externo ao Neon (ex.: bucket privado R2/S3 ou nuvem pessoal com 2FA), nunca no
  repositório Git.
- **Retenção mínima:** 14 a 30 backups diários + 1 cópia mensal (últimos 3 meses).
- **Teste trimestral de `pg_restore`:** restaurar o dump mais recente em um Postgres 16
  local descartável (nunca em produção) e validar schema + contagens:
  ```bash
  pg_restore --no-owner --no-privileges -d "<DATABASE_URL_DESCARTAVEL>" verdemais-AAAA-MM-DD.dump
  ```

---

## 3. Procedimento de restauração de emergência em produção

### Cenário A — Incidente ocorrido há menos de 6 horas (PITR no Neon)
1. Criar um novo branch a partir de `production` no ponto anterior ao incidente (seção 1).
2. Validar integridade dos dados nesse branch em modo somente leitura.
3. Promover o branch restaurado (*Set as default/primary*) no Neon **ou** atualizar
   `DATABASE_URL` no Render para apontar para o novo branch.
4. Disparar um deploy/restart manual no Render e validar `GET /healthz` + fluxos críticos.

### Cenário B — Incidente ocorrido há mais de 6 horas (backup diário `pg_dump`)
1. Criar um branch vazio no Neon (ou novo database) sem apagar o estado atual antes de
   validar o restore.
2. Restaurar o arquivo `.dump` com `pg_restore --no-owner --no-privileges`.
3. Validar `schema_migrations`, contagens e integridade referencial.
4. Trocar `DATABASE_URL` no Render para o banco restaurado e reiniciar o serviço.

> As migrations do app são idempotentes e executam no boot (`src/lib/migrar.ts`), então
> um backup restaurado de uma versão anterior sobe de forma segura até o schema atual.
