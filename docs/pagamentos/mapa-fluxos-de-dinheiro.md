# Mapa dos fluxos de dinheiro (auditoria de pagamentos, passo 1)

Data: 2026-12-26. Somente leitura do código: **nada foi alterado**.
Valores no banco: sempre em centavos. A entidade `TransactionEntity` devolve reais nos getters (`/100`) e o repositório volta a multiplicar por 100 (conferido no estorno: escala correta).

Legenda de confiança: **[lido]** li o código; **[a testar]** suspeita que precisa de teste para virar fato.

## 1. Contas onde o dinheiro mora

| Conta | Tabela | Quem é dono |
| --- | --- | --- |
| Carteira/benefício do usuário | `UserItem` (+ `UserItemHistory`) | usuário do app (pré-pago, pós-pago/limite, "Correct" = cashback) |
| Conta do parceiro | `BusinessAccount` (+ histórico) | lojista |
| Conta da plataforma | `CorrectAccount` (+ histórico) | Correct |
| Crédito a liberar do parceiro | `PartnerCredit` (PENDING até a data de liquidação) | lojista (pós-pago) |
| Custódia de pedido | `EcommerceOrderCustody` (HELD/RELEASED/REFUNDED) | pedido com entrega |
| Fatura do empregador | `Invoice` | empresa (pós-pago) |

## 2. Fluxos

### F1. Pagamento no balcão pelo app (QR da loja), pré-pago
- Entrada: `process-payment-by-app-user` → `processSplitPrePaidPaymentTest` (o método sem "Test" **não é chamado por ninguém**, é código morto).
- Quem paga: usuário, com **PIN** (bcrypt, sem limite de tentativas).
- Debita `UserItem` do valor líquido; credita parceiro (`partner_credit_amount`), plataforma (`platform_net_fee_amount`) e cashback na carteira "Correct" do usuário. Tudo em uma `$transaction` com histórico.
- Conferências de status `pending` e de saldo são feitas **antes** e **fora** da transação do banco; dentro, a leitura do saldo e o `decrement` não são condicionados. **[a testar]** dois toques simultâneos podem debitar duas vezes ou deixar o saldo negativo; a última atualização da transação não exige `status = pending`.

### F2. Pagamento no balcão pelo app, pós-pago (limite do empregador)
- `processSplitPostPaidPayment`: debita o limite do `UserItem`, credita plataforma e cashback na hora, e cria `PartnerCredit` **PENDING** para o parceiro, com data de liquidação calculada pelo ciclo do empregador.
- Exige `cycle_end_day` do empregador. O dia de corte tem regra pendente (já anotada).
- Mesmo padrão de leitura-depois-escrita de F1.

### F3. Pagamento com token offline (maquininha/POS)
- `process-pos-payment-by-offline-token` → `processOfflineTokenPayment`. Sem PIN (o token faz esse papel).
- Cria a `Transactions`, debita usuário, credita parceiro e plataforma, cashback, marca o token `CONSUMED`, tudo em uma transação.
- **[a testar]** a atualização do token para `CONSUMED` não exige `status` anterior: dois usos simultâneos do mesmo token podem passar.

### F4. Pagamento de parceiro para parceiro (conta líquida/créditos)
- `process-payment-by-partner` → `processPaymentByBusiness`. Gasta primeiro `PartnerCredit`, depois saldo líquido; **tem trava de saldo negativo** (aborta se ficar < 0). É o único fluxo com verificação posterior do saldo real.

### F5. Pix: recarga do usuário (`CASH_IN_PIX_USER`)
- Webhook `POST /webhooks/sicredi-pix` → `processCashInUser` → `processAppUserPixCreditPayment` (credita `UserItem`).
- **Sem autenticação nenhuma na rota** [lido]. Qualquer um que conheça um `txid` pendente e o valor exato pode forçar o crédito (o `txid` é a única barreira). O sistema não consulta o banco para confirmar o pagamento.
- **Bug de arredondamento [lido + calculado]:** `parseFloat(valor) * 100` produz 1998,9999999999998 para R$ 19,99 (e erra também 0,29, 1,15, 4,35…). O repositório compara com `!==`, então esses Pix **pagos de verdade são recusados** com 409 e o usuário não recebe. A conferência de valor no caso de uso está comentada.
- Idempotência: confere `status = pending` antes, mas o `update` final não tem a condição. **[a testar]** webhook reenviado em paralelo.

### F6. Pix: outros tipos no mesmo webhook
- `CASH_IN_PIX_PARTNER`: não implementado (501). `SUBSCRIPTION_PAYMENT`, `ONBOARDING_PIX` (registra receita da plataforma, `registerPlatformRevenue`), `COMPANY_PRE_PAID_RECHARGE` (aprova pedido da empresa e credita os `UserItem` dos funcionários em `approveOrderTransaction`). Mesma ausência de autenticação do webhook.
- Em `approveOrderTransaction`, o pedido vai para `PAID` sem condição de status anterior. **[a testar]** reenvio duplicado credita duas vezes os funcionários?

### F7. Transferência entre cartões do usuário e entre usuários (TEI)
- `execute-tei-transfer`, `transfer-between-own-cards` → `executeTeiTransfer`. Lê os dois saldos, confere `balance < amount` e grava saldo **absoluto** (`balance: payerBalanceAfter`), não decremento. **Risco de perda de atualização** sob concorrência [a testar]. **Nenhum PIN** nesses casos de uso (a conferir se a rota exige).

### F8. Assinaturas
- `executeCheckoutWithBalance` e `cancelSubscriptionAndItem` (repositório de assinaturas): pagamento com saldo e cancelamento. **Ainda não lidos em detalhe.**

### F9. E-commerce (carrinho e pedidos)
- Já auditado nas fases A–C2: dinheiro em custódia, liberação ao repasse, estorno integral em cancelamento, PIN no checkout, cotação com validade. Cobertura de 63 testes e2e. Fica como referência de padrão correto: atualizações condicionadas por status (`updateMany ... where status`).

### F10. Estornos e cancelamentos
- `refundPartnerSale` (parceiro e admin): prazo de 7 dias e `status success`; cancela o `PartnerCredit` PENDING; devolve ao usuário ou à empresa pagadora; debita parceiro (**bloqueia se o saldo do parceiro for menor**), plataforma e retira o cashback. Escala dos valores conferida e correta.
- Sem PIN nem 2º fator no estorno do admin (`cancel-sale-by-admin`).
- Verificação de status fora da transação: **[a testar]** dois estornos simultâneos da mesma venda.

### F11. Faturamento do empregador e rollover do pós-pago
- `GenerateEmployerInvoicesJob` (cron diário) gera faturas e faz `executeRolloverTransaction`; `pay-invoice` marca a fatura como paga (sem mover saldo no trecho lido). Ainda a ler a fundo.

### F12. Liberação de créditos ao parceiro pós-pago
- `PartnerCredit` PENDING vira disponível na data de liquidação. A rotina de liberação ainda não foi localizada com certeza; `release-credits-to-employees` está **quase todo comentado**.

## 3. Lista de problemas por gravidade (primeira rodada)

| Gravidade | Problema | Onde |
| --- | --- | --- |
| Alta | Webhook do Pix sem autenticação nem confirmação com o banco | `/webhooks/sicredi-pix` |
| Alta | Pix de valores como R$ 19,99 recusado por arredondamento (cliente paga, não recebe) | `process-pix-webhook` + repositório |
| Alta | Pagamentos sem trava atômica: saldo e status conferidos fora da transação (duplo toque, token reutilizado) | F1, F2, F3 |
| Média | TEI grava saldo absoluto (perda de atualização) e sem PIN | F7 |
| Média | PIN sem limite de tentativas | todos os fluxos com PIN |
| Média | Estorno sem condição de status na gravação final | F10 |
| Baixa | Código morto `processSplitPrePaidPayment`; nome "Test" em método de produção | repositório |
| Baixa | Testes que já falham (business-club 1, list-recharge-orders 2) | baseline |

## 4. O que falta ler antes de fechar o mapa
F8 (assinaturas), F11 (rollover/fatura), F12 (liberação), `block-or-cancel-user-item-by-employer`, `benefit-groups` e `accounts-history`.

## 5. Próximos passos propostos (nenhum executado)
1. Você valida este mapa.
2. Escrever **testes que provam** cada suspeita marcada [a testar] (concorrência) antes de corrigir.
3. Corrigir por ordem de gravidade, cada correção com teste que falha sem ela.
4. Limite de tentativas de PIN e relatório de conciliação (soma das contas = soma dos históricos).

## 6. Status das correções (2026-12-26)

Testes de prova: `src/tests/e2e/Payments/money-safety.e2e-spec.ts` (13 testes; 8 falhavam antes das correções).

| Problema | Situação |
| --- | --- |
| Saldo negativo / débito duplo em F1, F2, F3 e TEI | **Corrigido**: débito condicional (`balance >= valor`) e cobrança reivindicada só se ainda `pending`; token offline só vira `CONSUMED` se estava `ACTIVE`; TEI credita por incremento, não por saldo absoluto |
| Pix de R$ 19,99 etc. recusado | **Corrigido** (`Math.round`) |
| Pix creditado em dobro no reenvio | **Corrigido** (reivindicação atômica; reenvio responde 200) |
| Webhook do Pix aberto | **Parcial**: chave `PIX_WEBHOOK_SECRET` implementada; enquanto não for definida em produção a rota segue aberta (log de aviso). Falta combinar com o Sicredi como enviar a chave |
| Webhook TaxiMachine aberto quando a chave não está definida | **Corrigido** (recusa se `TAXIMACHINE_WEBHOOK_SECRET` vazia) |
| Estorno sem condição de status | Pendente |
| Token offline concorrente (teste) | Corrigido no código; sem teste de concorrência dedicado |
| Limite de tentativas de PIN | Pendente |
| `approveOrderTransaction` (recarga da empresa) em reenvio | Pendente de teste |

### Achados do code-review (2026-12-26)
| Achado | Situação |
| --- | --- |
| Checkout do e-commerce conferia saldo e estoque fora da trava | **Corrigido** (débito e estoque condicionais; funções em `infra/databases/money-guards.ts`) |
| Segundo toque no pagamento derrubava a tela de quem já pagou (SSE de falha) | **Corrigido** (erro marcado `alreadyProcessed`, sem aviso de falha) |
| "Pix de R$ 1000 numa cobrança de R$ 10 seria creditado" | **Não procede**: o repositório recusa valor diferente do cobrado (há teste) |
| Webhook do Pix aberto sem `PIX_WEBHOOK_SECRET` | Mantido aberto por decisão de ativação gradual; **definir a chave em produção** |
| Pós-pago credita à plataforma a taxa bruta (`fee_amount`) e não a líquida | **Pendente**: precisa de teste e de decisão de regra de negócio antes de mudar |
| Webhook Machine: evento sem entrega é gravado e o reenvio é ignorado; cron de "sem motorista" sem alerta se a Machine falhar; chamada de entregador com erro ambíguo | Fase D (entregas) |
| PIN sem limite de tentativas (inclui checkout) | Pendente |

## 7. Pós-pago: auditoria (2026-12-26)
Testes: `src/tests/e2e/Payments/postpaid.e2e-spec.ts`. Os `it.failing` descrevem o comportamento correto que ainda não existe; quando for corrigido, trocar por `it`.

| # | Achado | Gravidade |
| --- | --- | --- |
| 1 | Plataforma recebia a taxa bruta e o usuário também recebia o cashback da plataforma (R$ 1,00 a mais por R$ 100). **Corrigido em 2026-12-26** após confirmação: a plataforma dá cashback também no pós-pago e recebe a taxa líquida | Alta |
| 2 | **(Corrigido: `ReleasePartnerCreditsJob`, ainda sem a condição de fatura paga)** Nada convertia o crédito pendente da loja (`PartnerCredit` PENDING) em saldo disponível.** `settle()` só existe na entidade; não há job nem rota. A loja nunca recebe o pós-pago | Alta |
| 3 | Pagar a fatura só grava `PAID`: não libera crédito de loja, não confere valor nem origem; nenhum job marca `OVERDUE` | Alta (consequência de 2) |
| 4 | **Corrigido:** `/admin/invoices` agora exige administrador (a taxa de cadastro do parceiro usa outra rota, liberada ao vendedor) | Alta |
| 5 | Fatura `CANCELED` pode ser marcada como paga | Média |
| 6 | Controller de pagar fatura (e outros 9 de 208) sem tratamento de erro; `express-async-errors` instalado mas nunca carregado: erro 400/404 trava a requisição sem resposta | Média |
| 7 | Data de acerto da loja usa o dia do servidor (UTC), enquanto a fatura usa o fuso da empresa: compra entre ~20h e 24h (Campo Grande) no dia do corte cai no ciclo seguinte na loja e no ciclo certo na fatura | Média |
| 8 | Vencimento da fatura é 1 dia após o fechamento; comentário diz 5 dias | Baixa (definir) |
| 9 | Renovação de limite grava saldo absoluto e roda mesmo sem a fatura paga | Média (regra a confirmar) |
| 10 | Dia de corte ausente bloqueia a compra (404): comportamento seguro, coberto por teste | OK |

## 8. Regras de negócio confirmadas pelo dono do produto (2026-12-26)
Pós-pago e créditos da loja:
1. A venda pós-pago gera **crédito** para a loja na hora. Esse crédito pode ser gasto a qualquer momento **dentro da rede Correct** (pagamento entre parceiros), mas **não pode ser sacado**.
2. Na **data de liberação** o crédito vira **saldo sacável** (`BusinessAccount.balance`). A tela do parceiro separa os dois tipos de saldo.
3. Se o parceiro paga uma compra usando esse crédito, o valor vira um **novo crédito** para o parceiro que vendeu, com a data de liberação dele (fluxo B2B, `processPaymentByBusiness`).
4. **Data de liberação:** dia 25, 2 meses depois da compra (+1 mês se a compra foi depois do dia de corte do empregador). Atraso de 2 meses é intencional.
5. **A loja recebe independentemente de o empregador ter pago a fatura.** O risco de inadimplência do empregador é do negócio (inclusive o cashback dado antes do pagamento). Não há condição de fatura paga na liberação.
6. A plataforma dá o cashback também no pós-pago (recebe a taxa líquida).

Consequência técnica: `ReleasePartnerCreditsJob` está de acordo com as regras; não precisa de ligação com a fatura.

## 9. Estorno de venda (2026-12-26)
Corrigido em `refundPartnerSale`: venda reivindicada de forma atômica (só estorna se ainda `success`), débito condicional da loja, e cobrança da parte já gasta de um crédito pendente. Testes: `src/tests/e2e/Payments/refund.e2e-spec.ts`.

Decisão confirmada: se o usuário já gastou o cashback, a carteira Correct pode ficar **negativa** (dívida abatida pelo próximo cashback). Não é bug.

Estorno de compra entre parceiros (B2B) testado e corrigido (`refund-b2b.e2e-spec.ts`): a compradora recebe de volta os créditos que gastou (ou saldo, se já liquidados), perde o cashback (pode ficar negativa se já gastou, igual ao estorno para o usuário), e todos os créditos da loja vendedora são cancelados. O pagamento B2B passou a reivindicar a cobrança (duas tentativas simultâneas não cobram duas vezes).

Resolvido na seção 11: venda estornada depois de entrar em fatura devolve o valor na carteira Correct do colaborador e a fatura não muda.

## 10. Relatório de conciliação (somente leitura)

Comando: `npm run report:reconciliation` (banco local). Em banco remoto, conferir o banco impresso e acrescentar `--allow-remote`. `--json` traz o relatório completo. Termina com código 1 se achar algum ERRO. Código em `src/modules/Payments/Reconciliation/`, teste em `src/tests/e2e/Payments/reconciliation.e2e-spec.ts`.

| Verificação | Gravidade | O que indica |
| --- | --- | --- |
| Saldo negativo (benefício, loja) | ERRO | Débito sem proteção ou dinheiro criado/perdido |
| Saldo negativo da conta Correct | INFO | Esperado quando um estorno devolve cashback já gasto |
| Linha de extrato em que depois − antes ≠ valor | ERRO | Extrato gravado errado |
| Extrato com salto / saldo atual ≠ último saldo do extrato | ATENÇÃO | Saldo mudou sem extrato (ex.: limite do empregador) ou gravação errada; conferir caso a caso |
| Venda aprovada no balcão sem lançamento no extrato do cliente | ERRO | Dinheiro saiu sem registro |
| Cobrança Pix pendente há mais de 2 dias; assinatura aguardando Pix há mais de 2 dias | INFO | Pix vencido nunca limpo (ainda não há rotina de limpeza) |
| Cobrança de balcão pendente há mais de 2 horas | ATENÇÃO | Rotina de abandono pode não estar rodando |
| Assinatura ativa sem data de término / vencida há mais de 2 dias | ATENÇÃO | Assinaturas antigas pagas por Pix (sem fim) ou rotina de expiração parada |
| Crédito da loja pendente com liberação vencida há mais de 2 dias | ATENÇÃO | `release-partner-credits` não está agendada |
| Crédito da loja com saldo/gasto negativo | ERRO | Gravação incoerente |

## 11. Fatura do empregador com linhas e estorno depois do fechamento (2026-12-28)

**Fatura com "foto".** A tabela `employer_invoice_lines` guarda uma linha por venda cobrada (colaborador, CPF, matrícula, benefício, loja, data, valor). A fatura e as linhas são gravadas na mesma transação, com trava por empregador, e o total é conferido contra a soma das linhas. `transaction_uuid` é único: uma venda nunca entra em duas faturas. Vendas estornadas entre a leitura e a gravação são retiradas dentro da transação (`FOR UPDATE`). Vários benefícios pós-pago do mesmo empregador e ciclo viram uma fatura só. O início do ciclo é calculado no fuso da empresa (`invoice-cycle.ts`); antes ficava um dia antes e esse dia era cobrado duas vezes.

**Estorno depois do fechamento.** Se a venda tem linha de fatura, o valor volta na carteira pessoal "Correct" do colaborador (com extrato `REFUND_RECEIVED`), a linha é marcada (`refunded_at`, `refunded_amount`), a fatura não muda e o limite pós-pago não é restaurado (o ciclo já fechou e o limite já foi renovado). Sem linha de fatura, o estorno devolve ao limite, como antes. Vale para o estorno de venda da loja e para o cancelamento de pedido do e-commerce.

**Pedido de e-commerce com dinheiro retido.** A venda fica `pending` com custódia `HELD` até a entrega, e o limite do colaborador já foi usado na compra. Ela é cobrada na fatura do ciclo da compra (pelo valor total debitado, frete incluso), mesmo ainda pendente; se for entregue depois, não é cobrada de novo; se for cancelada depois, o valor volta na carteira Correct. Venda `pending` sem custódia `HELD` não é cobrada. Só entra em fatura o que foi pago com benefício pós-pago de empregador: usuário avulso (só carteira Correct) nunca entra.

**Renovação de limite.** Só roda quando a fatura do ciclo é criada, não em reexecuções do mesmo ciclo. Ainda grava o saldo absoluto (item 9 da seção 7).

**Relatório da fatura.** `GET /admin/invoices/:uuid[/export.csv|/export.pdf]` (só administrador da Correct) e `GET /business/invoices/:uuid[...]` (só a própria empresa; fatura de outra empresa responde 404; sem empresa identificada no login, 403). Mesmos dados nas duas pontas. CSV `?tipo=resumo|detalhe` (Excel brasileiro). PDF por Chromium sem tela; localmente use `PDF_CHROME_PATH`.

**Carteira Correct.** Todo cadastro de usuário passa por `correct-wallet.ts`: usa o benefício informado ou `CORRECT_ITEM_UUID` (que é o item benefício "Correct", não a conta da administradora, que é `correct_account`). Sem nenhum dos dois, o cadastro é recusado. Importar de novo um usuário antigo sem carteira, ou cadastrá-lo como colaborador, cria a carteira.

**Conciliação.** Novas verificações: fatura com total diferente da soma das linhas, linha estornada sem entrada no extrato da carteira Correct, usuário do app sem carteira Correct.

**Pendências conhecidas.**
- Faturas geradas antes desta mudança não têm linhas (sem backfill); na produção ainda não havia, mas a verificação de total acusaria qualquer uma que exista.
- A tela ao vivo de consumo do RH (`get-postpaid-consumption`) exclui vendas estornadas e pode ficar abaixo da fatura depois de um estorno pós-fechamento; o relatório da fatura é a referência.
- Quem pode baixar o relatório: hoje qualquer usuário da empresa (sem `requireRole`), igual à listagem de faturas. Decisão de produto.
- Saque do saldo da carteira Correct não é automatizado.
