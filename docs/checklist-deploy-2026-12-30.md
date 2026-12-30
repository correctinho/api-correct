# Checklist de deploy (2026-12-30)

Substitui, para este deploy, o `docs/entregas-machine/checklist-deploy.md` (de 24/12). As **entregas continuam desligadas** (`DELIVERY_ENABLED` ausente ou `false`). Quem envia ao GitHub e publica é o dono do produto; o assistente prepara e confere.

> Não consigo ver a produção daqui. A lista de migrations pendentes abaixo é a esperada: **o `migrate status` em produção é quem manda**. Se listar outras, pare.

## O que sobe (commits ainda não enviados)
| Repositório | Branch | A enviar |
| --- | --- | --- |
| `api-correct/prisma` (submódulo) | dev | 10 commits (11 migrations) |
| `api-correct` | dev | 38 commits |
| `correct-admin-platform` | dev | 10 |
| `empregador-syscorrect-lts` | dev | 6 (+ 2 fusões antigas de PR que a `dev` remota ainda não tem; os 6 foram movidos da `main` para a `dev` em 30/12) |
| `megapp-correct` | dev | 8 |
| `parceiros-correct` (portal do parceiro) | dev | 3 |
| `partner-first-register-form`, `pdv-parceiros-syscorrect` | - | nada |

Não fazem parte: `.gitignore` alterado, `.claude/` e `organizador-bugs/` na API.

## 0. Antes de tudo
- [ ] **Backup do banco de produção** (snapshot/branch no Neon).
- [ ] Rodar os testes (suíte completa em lotes de 10 arquivos) e conferir só as 3 falhas antigas (`business-club` 1, `list-recharge-orders` 2).
- [ ] Combinar o horário do deploy (de preferência fora do pico) e avisar os parceiros do cashback pago pela loja, se ainda não avisou (ver checklist de 24/12, passo 4).

## 1. Enviar ao GitHub, nesta ordem
1. [ ] `prisma/` (submódulo) primeiro.
2. [ ] `api-correct` (`dev`).
3. [ ] Painel admin, portal do parceiro e Mega App (`dev`).
4. [ ] Empregador (`dev`), junto com os outros painéis.
Enviar `dev` não publica nada se o deploy só ocorre ao juntar `dev` em `main`.

## 2. Banco de produção: migrations ANTES da API
Terminal com `DATABASE_URL` e `DIRECT_URL` de **produção**:
- [ ] `npx prisma migrate status`: deve listar exatamente estas 11 (e nenhuma outra):
  1. `20261226154954_order_courier_call`
  2. `20261228000858_employer_invoice_lines`
  3. `20261228120000_user_item_cycle_limit`
  4. `20261228120100_zero_inactive_postpaid_balance` (zera saldo de pós-pago **inativo**; é a única que altera dados)
  5. `20261228130000_business_invoice_due_days`
  6. `20261228140000_postpaid_suspension_and_overdue_reminder`
  7. `20261229120000_employer_invoice_proofs`
  8. `20261229140000_manual_credits`
  9. `20261229160000_wallet_withdrawals`
  10. `20261229180000_cash_reconciliations`
  11. `20261230100000_correct_account_entries`
- [ ] `npx prisma migrate deploy` (nunca `migrate dev` nem `db push`).
- [ ] `npx prisma migrate status` de novo: "Database schema is up to date".
- Por quê antes: a API nova lê colunas novas. Banco novo com API antiga é seguro (só acrescentam). Atenção à nº 4: se algum pós-pago inativo tiver saldo que você queira preservar, conferir antes.

## 3. Variáveis de ambiente na Vercel (API)
Obrigatórias para o que é novo:
- [ ] `SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS`: avisos de saque, comprovante de fatura, recarga e diferença no caixa. Vazia = nenhum aviso.
- [ ] `CRON_SECRET`: existe? Senão, criar (longo e aleatório).
- [ ] `PIX_WEBHOOK_SECRET` e o webhook do Pix no banco: o segredo vai no header `x-webhook-secret` ou na URL cadastrada com `?token=<chave>`. Vazia = rota aberta.
- [ ] `CORRECT_ITEM_UUID`: o benefício "Correct" **existe em produção** e o uuid confere (toda carteira Correct nasce dele).
- [ ] `EMPLOYER_FRONTEND_URL` (link nos e-mails de fatura vencida) e as variáveis `MAIL_*` já usadas.
- [ ] `STORAGE_PROVIDER` **não** definir como `fake` (é ignorado em produção, mas não deixe): comprovantes precisam ir ao bucket R2 real. Conferir `R2_*`.
- [ ] `DELIVERY_ENABLED` ausente ou `false`.
Só quando ligar as entregas: `TAXIMACHINE_*`, `TAXIMACHINE_WEBHOOK_SECRET`, `MURALHA_ACCOUNT_UUID`, `DELIVERY_CANCEL_REASON_ID`.

## 4. Publicar, nesta ordem
1. [ ] **Mega App junto ou antes da API**: a transferência entre usuários passa a exigir PIN, e há textos novos ("Crédito da Correct", "Saque solicitado/estornado") e o botão "Sacar por Pix". App antigo sem o PIN não consegue transferir.
2. [ ] **API**: juntar `dev` em `main` (PR) e esperar a Vercel terminar sem erro.
3. [ ] **Portal do parceiro** (botão "Chamar entregador") e **painel admin** (Saques, Créditos manuais, Caixa, comprovantes de fatura, relatórios).
4. [ ] **Empregador** (`dev` → `main`, por pull request): botão "Enviar comprovante", banner de fatura vencida, aba Faturas.

## 5. Conferência logo após a API
- [ ] Login do admin funciona.
- [ ] `POST /cron/invoices/mark-overdue` com `x-cron-secret` responde 200.
- [ ] Menu **Saques**, **Créditos manuais** e **Caixa** abrem no painel admin.
- [ ] Gerar o **PDF** de uma fatura (usa `@sparticuz/chromium` na Vercel; nunca foi testado em produção).
- [ ] Teste real pequeno, por você: pedir um saque de R$ 10 no app e conferir o aviso no Slack, o débito na carteira e o extrato; depois recusar no painel e conferir o estorno.
- [ ] Mandar um push de teste (OneSignal).
- [ ] **Rodar o relatório de conciliação em produção junto com o assistente** (`npm run report:reconciliation -- --allow-remote`, conferindo o banco impresso antes).
- [ ] Fazer a **primeira conferência de caixa** com o saldo real do Sicredi. Se houver diferença, é a hora de lançar o que faltar (tarifas, entradas por fora) e entender; é o ponto de partida da rotina diária.

## 6. cron-job.org (todas `POST`, header `x-cron-secret`)
- [ ] `/cron/run-all-daily`, 1 vez por dia: já inclui expirar assinaturas, período de carência, **gerar faturas**, cancelar cobranças abandonadas e **marcar faturas vencidas** (com o lembrete por e-mail).
- [ ] `/cron/payments/release-partner-credits`, 1 vez por dia: **não está** no `run-all-daily`; agendar à parte por enquanto (a correção definitiva ficou como pendência).
- [ ] `/cron/ecommerce/expire-orders`: só quando as entregas forem ligadas.
- Em seguida, conferir no log da Vercel que as três primeiras execuções responderam 200.

## 7. Rotina depois do deploy
- [ ] Definir quem é o financeiro (com acesso de admin) e o substituto, o horário e a regra de fim de semana; preencher o guia `docs/pagamentos/guia-conferencia-diaria-caixa.md`.
- [ ] Criar o acesso de administrador para essa pessoa no painel.

## Se algo der errado
- Voltar o **código** (reverter o deploy na Vercel) é seguro: as migrations só acrescentam e o código antigo as ignora. Exceção: a nº 4 zerou saldo de pós-pago inativo (só o backup restaura).
- Não apagar colunas ou tabelas novas. Voltar o **banco** só pelo backup, em último caso.
- Saques, créditos manuais e lançamentos de caixa feitos **depois** do deploy não voltam sozinhos com o código antigo: se precisar reverter, falar comigo antes.

## Pendências conhecidas, fora deste deploy
Bloqueio automático por atraso de fatura (precisa de cláusula contratual); arrumar a rotina de liberar créditos de parceiros dentro do `run-all-daily`; saque do parceiro (loja); crédito manual feito por engano; Pix recebidos x créditos (depende da Sicredi); entregas (Machine e tela Pedidos).
