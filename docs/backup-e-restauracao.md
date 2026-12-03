# Backup e restauração (Neon)

O banco de produção está no Neon. O app não faz backup próprio: quem guarda o
histórico é o Neon, com restauração para um momento do passado
(*point-in-time restore*). A janela de restauração depende do plano — confira
em **Neon Console → Settings → Storage / History retention**.

## Checklist (fazer uma vez e depois a cada trimestre)

1. **Confirmar a retenção.** No console do Neon, anotar quantas horas/dias de
   histórico o plano guarda. Se for pouco para o seu gosto, aumentar ou
   complementar com o dump abaixo.
2. **Testar uma restauração de verdade** (sem tocar em produção):
   - Console → *Branches* → *Create branch* → "From a point in time" → escolher
     um horário de ontem.
   - Copiar a connection string da branch nova.
   - Rodar o app localmente apontando para ela:
     `DATABASE_URL="<string da branch>" ADMIN_PASSWORD=qualquer npm run dev`
   - Entrar e conferir que os lançamentos daquele horário estão lá.
   - Apagar a branch de teste.
3. **Dump fora do Neon (opcional, recomendado mensal):**
   ```
   pg_dump --format=custom --no-owner --file=verdemais-AAAA-MM-DD.dump "<DATABASE_URL de produção>"
   ```
   Guardar o arquivo fora do computador (nuvem pessoal). Restaurar em um banco
   vazio com `pg_restore --no-owner -d "<DATABASE_URL de destino>" arquivo.dump`.

## Se precisar restaurar produção

1. Criar uma branch a partir do momento anterior ao problema (passo 2 acima).
2. Conferir os dados nela.
3. No Neon, promover a branch (*Set as default/primary*) **ou** trocar a
   `DATABASE_URL` no Render para a string da branch restaurada.
4. Fazer um deploy manual no Render para o app reconectar.

As migrations são idempotentes e rodam no boot, então a branch restaurada sobe
com o schema atual mesmo que seja de antes de alguma migration.
