# Testes de ponta a ponta

Sobem o app de verdade contra um Postgres descartável e exercitam os fluxos que
mexem em dinheiro — criar, parcelar, receber, editar. É a parte que os testes de
`lib/` não alcançam, porque ali tudo é função pura.

## Rodar

```bash
scripts/e2e.sh
```

O mesmo script roda no GitHub Actions a cada push (`.github/workflows/ci.yml`).

O script cria um Postgres temporário, aplica as migrations, sobe o servidor
numa porta livre, roda os fluxos e derruba tudo no fim — inclusive se um teste
estourar. Nada toca banco de produção: ele se recusa a rodar se `DATABASE_URL`
já estiver apontando para algum lugar.

## O que cada bloco protege

| Bloco | O defeito que ele impede de voltar |
|---|---|
| Portaria | Rota protegida respondendo sem token, ou aceitando token inválido |
| Entrada | Data impossível (31/02), valor negativo, 201 parcelas, texto no lugar de número |
| Cartão | 12 parcelas caindo em menos de 12 faturas — o empilhamento de 2026 |
| Edição | Trocar a CATEGORIA movendo parcela de fatura: foi isto que apagou outubro |
| Recebimento | Total congelado no contratado enquanto o índice já corrigiu as parcelas |
| Isolamento | Uma conta lendo, editando ou apagando lançamento de outra |
| Coerência | Dashboard, Diagnóstico e Projeção divergindo sobre score e confiança |
| Recorrências | Ajuste feito em Despesas sumindo da linha do tempo; despesa real vinculada às cegas num mês que já tinha a sua; compra em 12x sugerida como recorrência; excluir a recorrência apagando despesa real |
| Assinaturas | Aumento de preço virando duas assinaturas; parcela virando assinatura |
| Importação | Receita do extrato entrando solta quando bate na regra de uma recorrência |
| Lançar mês | Mês que faltou criado sem o cartão, a tag ou a categoria dos outros; passado entrando pendente; mesmo mês lançado duas vezes |
| Outro nome | "Evolução de obra" confirmado em "Juros de obra" não ensinando a regra; editar a regra apagando o que foi aprendido |
| Dividir | ChatGPT e Claude presos numa recorrência só |
| Financiamento | Entrada parcelada e evolução de obra de Despesas fora do painel; o mesmo nome não entrando sozinho no mês seguinte; excluir o financiamento apagando a entrada |
| Juros | Conta parcelada no cartão sem os juros separados; compra antiga sem como informar o à vista; à vista negativo aceito |

## Por que o navegador não está aqui

A varredura de telas precisa de Playwright e de uma volta pelas bibliotecas de
CDN (ver o achado sobre dependência externa no relatório de QA). Ela vive em
`tests/e2e/telas.py` e roda à parte, porque depende de um binário de navegador
que nem toda máquina tem.
| Segurança (`seguranca.mjs`) | Página sem CSP/nosniff/X-Frame-Options; CORS aberto; token em texto puro no banco; cookie sem HttpOnly; hash de senha antigo que não é regravado; escrita só com cookie vinda de outro site; corpo gigante; senha de 7 caracteres |
| Conta (`conta.mjs`) | "Esqueci minha senha" revelando se a conta existe; link usado duas vezes ou vencido; sessão antiga sobrevivendo à troca; exportação com hash ou token; exclusão deixando linha para trás |
| Vínculo em coluna | Editar a observação de uma parcela e ela ficar órfã ao excluir o financiamento |
