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
- Entrada: `process-payment-by-app-user` → `processSplitPrePaidPayment` (em 2026-12-28 o método antigo, que era código morto, foi apagado e o que estava em uso perdeu o sufixo "Test").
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
| ~~Baixa~~ | ~~Código morto `processSplitPrePaidPayment`; nome "Test" em método de produção~~ **Corrigido em 2026-12-28** | repositório |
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
| 3 | Pagar a fatura só grava `PAID`: não libera crédito de loja, não confere valor nem origem; ~~nenhum job marca `OVERDUE`~~ (corrigido, seção 13) | Alta (consequência de 2) |
| 4 | **Corrigido:** `/admin/invoices` agora exige administrador (a taxa de cadastro do parceiro usa outra rota, liberada ao vendedor) | Alta |
| 5 | Fatura `CANCELED` pode ser marcada como paga | Média |
| 6 | Controller de pagar fatura (e outros 9 de 208) sem tratamento de erro; `express-async-errors` instalado mas nunca carregado: erro 400/404 trava a requisição sem resposta | Média |
| 7 | Data de acerto da loja usa o dia do servidor (UTC), enquanto a fatura usa o fuso da empresa: compra entre ~20h e 24h (Campo Grande) no dia do corte cai no ciclo seguinte na loja e no ciclo certo na fatura | Média |
| 8 | **Corrigido em 2026-12-28 (seção 13):** vencimento por empresa (padrão 5 dias), rotina que marca vencida e ajuste manual da data | OK |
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

**Renovação de limite.** Só roda quando a fatura do ciclo é criada, não em reexecuções do mesmo ciclo. Ainda grava o saldo absoluto (item 9 da seção 7). (Atualizado na seção 12: a renovação agora é protegida contra compra simultânea e respeita o limite agendado.)

**Relatório da fatura.** `GET /admin/invoices/:uuid[/export.csv|/export.pdf]` (só administrador da Correct) e `GET /business/invoices/:uuid[...]` (só a própria empresa; fatura de outra empresa responde 404; sem empresa identificada no login, 403). Mesmos dados nas duas pontas. CSV `?tipo=resumo|detalhe` (Excel brasileiro). PDF por Chromium sem tela; localmente use `PDF_CHROME_PATH`.

**Carteira Correct.** Todo cadastro de usuário passa por `correct-wallet.ts`: usa o benefício informado ou `CORRECT_ITEM_UUID` (que é o item benefício "Correct", não a conta da administradora, que é `correct_account`). Sem nenhum dos dois, o cadastro é recusado. Importar de novo um usuário antigo sem carteira, ou cadastrá-lo como colaborador, cria a carteira.

**Conciliação.** Novas verificações: fatura com total diferente da soma das linhas, linha estornada sem entrada no extrato da carteira Correct, usuário do app sem carteira Correct.

**Pendências conhecidas.**
- Faturas geradas antes desta mudança não têm linhas (sem backfill); na produção ainda não havia, mas a verificação de total acusaria qualquer uma que exista.
- A tela ao vivo de consumo do RH (`get-postpaid-consumption`) exclui vendas estornadas e pode ficar abaixo da fatura depois de um estorno pós-fechamento; o relatório da fatura é a referência.
- Quem pode baixar o relatório: administrador da empresa e quem tem a permissão de finanças (`requireRole(['finances'])`, que também libera `all`); outros cargos recebem 403, na API e na tela (aba Faturas oculta). Decidido em 2026-12-28.
- Saque do saldo da carteira Correct não é automatizado.

## 12. Limite do benefício pós-pago e extrato de toda movimentação (2026-12-28)

**Regra do dono do produto.** Todo movimento de valor em qualquer conta tem extrato. No pós-pago, o **aumento de limite vale na hora**; a **redução nunca vale na hora**: fica agendada e passa a valer no próximo ciclo. Redução urgente não existe por desenho; para impedir gastos agora, o RH usa o **bloqueio** do benefício (vale na hora).

**Campos no colaborador (`user_item`).**
- `balance`: quanto ele ainda pode gastar agora (limite menos o consumo do ciclo).
- `cycle_limit`: limite vigente neste ciclo.
- `next_cycle_limit`: limite agendado (só reduções) para a virada. Vazio quando não há agendamento.
- Migrations `20261228120000_user_item_cycle_limit` e `20261228120100_zero_inactive_postpaid_balance`: a primeira cria os dois campos e preenche os pós-pagos ativos/bloqueados já existentes com o valor do grupo (era o que a virada de ciclo já aplicava); sem grupo, usa o saldo. Limites individuais diferentes do grupo nunca foram guardados antes, então ficam com o valor do grupo até o RH ajustar. A segunda zera o saldo de pós-pago inativo (nunca ativado não pode ter saldo; o valor do grupo que alguns nasciam não tinha extrato). Aplicar as duas em produção antes da API.

**Troca de limite** (`PATCH /user-item/employer/limit`, valor em centavos). Só pós-pago, só benefício ativo, só da própria empresa.
- Aumento: soma a diferença ao saldo (o que já foi gasto continua contando), atualiza `cycle_limit`, descarta redução agendada e grava extrato `BALANCE_ADJUSTMENT` com a diferença.
- Redução: grava `next_cycle_limit`; o saldo não muda e não há extrato (nenhum valor se moveu).
- Pedir o limite atual cancela a redução agendada; pedir o mesmo valor sem agendamento não faz nada.
- A linha do colaborador é travada na transação (`SELECT ... FOR UPDATE`): uma compra simultânea não se perde.

**Virada do ciclo** (`PostpaidRolloverUsecase` + `renewCycleLimit`). Para cada colaborador ativo: novo limite = agendado, senão o vigente, senão o do grupo. O saldo volta a esse limite, `cycle_limit` é atualizado, o agendamento é limpo e o extrato `LIMIT_RENEWED` registra a diferença real, lida com a linha travada. Repetir a virada não duplica nada. Bloqueado também renova (ao ser reativado não pode voltar com o limite antigo nem com redução agendada pendente); cancelado e inativo não. As travas das linhas seguem sempre a ordem do `uuid` (rotinas simultâneas não se travam entre si). O limite individual deixa de ser trocado pelo do grupo (antes era).

**Ativação do benefício.**
- Primeira ativação (inativo → ativo), um a um ou em lote: o limite (grupo ou valor informado) entra como crédito com extrato `BENEFIT_CREDITED` e vira o `cycle_limit`.
- Reativar um benefício bloqueado e trocar de grupo **não devolvem o limite**: o consumo do ciclo continua contando (antes o saldo era reposto ao valor cheio).
- Ativo + valor novo no lote: segue a regra da troca de limite.
- **Nenhum benefício nasce com saldo** (cadastro do colaborador, cadastro do benefício na empresa e sincronização da lista de colaboradores). Pós-pago: o limite entra na ativação, com extrato. Pré-pago: o saldo só entra por **recarga**, em que o empregador informa quantos reais cada colaborador recebe; o valor do grupo é apenas um valor sugerido já escrito para conferência (decidido em 2026-12-28). Ativar pré-pago não credita nada. A resposta da ativação traz o saldo real gravado.

**Valor do grupo.** O grupo serve para o RH alterar vários colaboradores de uma vez. Editar o valor aplica a regra da troca de limite a cada membro ativo ou bloqueado pós-pago (aumento na hora, redução agendada), na MESMA transação que grava o novo valor do grupo (ou tudo, ou nada). **Decisão a confirmar:** isso também sobrescreve o limite individual de quem tem valor próprio (o grupo é a ferramenta de alteração em escala). Mudar só o nome não mexe em ninguém. A resposta traz `members_updated` com as contagens. Mover alguém de grupo não altera o limite dele.

**Demissão (`dismissEmployee`).** Pós-pago: benefício vira `cancelled` na hora e sai do grupo; as vendas já feitas continuam indo para a fatura (a fatura não depende do status do benefício); o benefício cancelado não recebe renovação e recusa troca de limite; agendamento pendente fica sem efeito. Pré-pago: com saldo vira `to_be_cancelled`; o colaborador **continua podendo gastar o saldo restante** (`canUserItemSpend` aceita `to_be_cancelled`; coberto por teste) e o benefício só é cancelado quando o saldo zera (`ProcessGracePeriodJob`, diário); sem saldo, cancela direto. Correção feita junto: a consulta dessa rotina não trazia os dados do benefício e quebrava assim que achava um item elegível. Está em avaliação transferir o saldo restante para a carteira Correct pessoal do colaborador e encerrar o benefício (ver pendências).

**Arquivos.** `src/infra/databases/postpaid-limit.ts` (regras e travas), repositório de `user_item`, casos de uso de troca de limite, ativação, grupo e virada de ciclo. Testes: `src/tests/e2e/Payments/postpaid-limit.e2e-spec.ts` (19 casos, incluindo compra simultânea).

**Pendências conhecidas.**
- O painel do RH ainda não tem tela para trocar o limite nem para mostrar "limite atual / a partir do próximo ciclo"; a regra vale na API.
- Pré-pago com saldo restante na demissão: hoje o colaborador gasta até zerar. Proposta em avaliação: transferir o saldo para a carteira Correct dele (com extrato nas duas pontas) e encerrar o benefício. Riscos a decidir: perde a restrição de uso do benefício (ex.: alimentação) e implicações regulatórias.
- Colaborador criado pela sincronização de membros do grupo (`sync-group-members`) nasce ativo com saldo zero e sem limite definido; recebe o limite na próxima virada. Já a sincronização da lista de colaboradores do benefício cria itens inativos, e aí o pós-pago nasce zerado.
- Troca de limite de benefício bloqueado direto pelo RH é recusada (400); só a edição do grupo alcança bloqueados.
- Pós-pago ativo sem grupo (retirado do grupo) não é renovado na virada (a busca é por grupo). Já era assim.
- A virada roda numa transação só (tudo ou nada, com tempo limite de 120 s): para milhares de colaboradores será preciso dividir em lotes (a renovação é idempotente).
- Reativar um benefício pós-pago `cancelled` continua proibido (recontratação precisa de decisão de produto).
- **Regra de ouro do saldo de benefício (item 8 concluído em 2026-12-28):** o saldo de `user_item` só muda por operação atômica que grava extrato (débito guardado, crédito de ativação, troca de limite, virada de ciclo, estorno, cashback, recarga, TEI, fatura). Os métodos genéricos do repositório (`upsert`, `create`, `update`) e os `upsert` dos cadastros de colaborador/assinatura **não gravam mais o saldo** (criam com 0 e nunca regravam no update; antes, a atualização por planilha podia zerar o saldo de quem já existia). Item de assinatura é acesso ao serviço e não carrega saldo. A conciliação passou a acusar `BENEFICIO_COM_SALDO_SEM_EXTRATO` (saldo sem nenhuma linha de extrato) além de `SALDO_DIFERE_DO_EXTRATO`; em dados antigos podem aparecer casos de antes desta regra.

## 13. Vencimento da fatura do empregador (2026-12-28)

**O vencimento do sistema é uma referência interna, sem valor jurídico.** O documento de cobrança (boleto ou Pix) é emitido à mão e tem a sua própria data; atraso não negativa a empresa em órgão de proteção ao crédito. Por isso o sistema registra e avisa, mas não cobra, não multa e não bloqueia ninguém.

- **Prazo por empresa:** campo `business_data.invoice_due_days` (padrão 5; vale de 0 a 90). A fatura vence no fim do dia (fechamento + N dias corridos), no fuso da empresa. Mudar o prazo vale só para as próximas faturas. Admin: `PATCH /admin/companies/:uuid/invoice-due-days` (`{ invoice_due_days }`), só empresa empregadora.
- **Ajuste de uma fatura:** `PATCH /admin/invoices/:uuid/due-date` (`{ due_date: "AAAA-MM-DD" }`), para casar com a data do boleto/Pix emitido. Só fatura em aberto (pendente ou vencida). Data futura devolve a fatura a pendente; data já passada não muda o status na hora (a rotina marca).
- **Rotina `MarkOverdueInvoicesJob`** (diária, 06:30 UTC, depois da geração de faturas; HTTP `POST /cron/invoices/mark-overdue`): muda `PENDING` com vencimento passado para `OVERDUE` (condicional, repetir não avisa duas vezes) e manda um aviso agrupado no Slack dos administradores. Falha no Slack não desfaz o status.
- **Pagar** continua manual pelo admin (`PATCH /admin/invoices/:uuid/pay`) e aceita fatura pendente ou vencida.
- O "valor em atraso" do painel do admin passou a somar também as faturas já marcadas como vencidas.
- **Lembrete por e-mail (fatura vencida):** a mesma rotina envia e-mail ao administrador e a quem tem a permissão Financeiro (usuários ativos) da empresa: no primeiro dia de atraso e depois a cada 7 dias, enquanto a fatura não for paga. O envio é reservado antes no banco (`employer_invoices.overdue_reminded_at`), então rodar a rotina duas vezes no mesmo dia não duplica; se nenhum e-mail sair, a reserva é desfeita e a próxima rodada tenta de novo.
- **Aviso no painel do empregador:** `GET /business/invoices/alert` (só Financeiro/administrador) devolve quantidade e valor das faturas vencidas e se as compras estão suspensas; o painel mostra um banner vermelho em todas as telas.
- **Suspensão manual das compras novas do pós-pago:** `PATCH /admin/companies/:uuid/postpaid-suspension` (`{ suspended, reason }`, só admin Correct; motivo de 5 a 300 caracteres). Grava `postpaid_suspended_at/reason/by` na empresa (empregador ou empregador_comercio). A checagem fica em `debitUserItemGuarded` (`assertPostpaidNotSuspended`), que toda compra usa: só benefício **pós-pago** da empresa suspensa é recusado ("temporariamente indisponível"). Pré-pago, carteira Correct, estornos, saldos, limites e compras já feitas não mudam. No painel admin: card "Compras no pós-pago" na página do empregador.
- **Decisões em aberto:** bloqueio automático de compras novas após X dias de atraso fica para depois, junto com o pagamento por Pix.
- Testes: `src/tests/e2e/Payments/invoice-due-date.e2e-spec.ts` (inclui lembrete e suspensão) e `invoice-lines.e2e-spec.ts`.

## 14. Comprovante de pagamento da fatura (2026-12-29)

O pagamento da fatura continua **manual**: a Correct emite o boleto/Pix fora do sistema e o empregador paga. O comprovante só **ajuda a conferir**: a fatura só vira Paga quando o admin confirma. Regras e fluxo completos em `docs/pagamentos/processos-manuais.md`, seção 2.

- **Tabela** `employer_invoice_proofs` (nunca apagada nem editada, só muda de status): `PENDING` (em conferência), `APPROVED`, `REJECTED` (com motivo, quem e quando). `employer_invoices.paid_confirmed_by` guarda quem confirmou o pagamento.
- **Empregador** (só Financeiro/administrador da empresa): `POST /business/invoices/:uuid/proofs` (campo `file`) e `GET /business/invoices/:uuid/proofs`. A fatura tem de ser da própria empresa (de outra empresa responde 404) e estar Pendente ou Vencida.
- **Arquivo:** PDF, JPG ou PNG, até 5 MB, **conteúdo real conferido** (não só a extensão); até 3 em conferência por fatura (um recusado libera a vaga). O limite é garantido no banco por trava por fatura, então envios simultâneos não passam de 3 (o arquivo que sobrar é apagado do bucket). Fica no bucket privado, pasta `invoice-proofs`.
- **Slack:** `sendInvoiceProofAlert` avisa os admins a cada comprovante recebido (se falhar, o comprovante continua registrado).
- **Admin Correct:** `GET /admin/invoices/:uuid/proofs` (com link temporário de 15 min para abrir o arquivo), `PATCH /admin/invoice-proofs/:uuid/reject` (`{ reason }`, 5 a 300 caracteres; avisa por e-mail o administrador e o Financeiro da empresa). **Confirmar = `PATCH /admin/invoices/:uuid/pay`**, que agora também aprova os comprovantes em conferência e grava quem confirmou, na mesma transação.
- **Listas de faturas** (empregador e admin) trazem `proofs: { pending_count, last_rejection }`; a empresa vê "Comprovante enviado, em conferência" ou o motivo da recusa.
- **Telas:** painel do empregador, aba Faturas do benefício (botão "Enviar comprovante"); painel admin, Faturamento (botão "Comprovantes", com a contagem em conferência).
- Testes: `src/tests/e2e/Payments/invoice-proofs.e2e-spec.ts`.

## 15. Crédito manual na carteira Correct (2026-12-29)

O admin da Correct leva dinheiro da **conta da Correct** para a **carteira Correct** de um usuário do app (pagamento a parceiro que também é usuário, bonificação, correção). Regras confirmadas em `docs/pagamentos/processos-manuais.md`, seção 4. **Não mexe no saldo do banco**: só troca o dinheiro de "balde" dentro do sistema (a saída do banco acontece no saque).

- **Tabela** `manual_credits` (nunca editada nem apagada): valor em centavos (> 0), motivo (`PARTNER_PAYMENT`, `BONUS`, `ERROR_CORRECTION`, `OTHER`), descrição obrigatória (10 a 300 caracteres), status `PENDING_APPROVAL` / `COMPLETED` / `REJECTED`, quem pediu, quem decidiu e quando.
- **Extrato nos dois lados**, ambos com `related_manual_credit_uuid` apontando para o crédito: `user_item_history` (`MANUAL_CREDIT`, valor positivo) e `correct_account_history` (`MANUAL_CREDIT_SENT`, valor negativo), com saldo antes e depois.
- **Movimento atômico** (`ManualCreditsPrismaRepository.moveMoney`): numa transação, débito condicional da conta da Correct (só se o saldo cobrir; nunca fica negativa, nem com créditos simultâneos), crédito na carteira Correct (criada se faltar) e as duas linhas de extrato. Qualquer falha desfaz tudo. Só usuário **ativo** recebe; só a carteira Correct recebe (nunca benefício de empregador).
- **Teto:** até R$ 5.000,00 (inclusive) é feito na hora. Acima, fica `PENDING_APPROVAL` sem mover dinheiro, até **outro** administrador aprovar (quem pediu não aprova o próprio; aprovações simultâneas movimentam uma vez só; na aprovação o saldo da conta da Correct é conferido de novo). Qualquer administrador pode recusar, com motivo.
- **API** (todas `correctIsAuth` + `requireCorrectAdmin`): `POST /admin/manual-credits` (`user_info_uuid`, `amount_cents`, `reason`, `description`), `GET /admin/manual-credits` (filtro `status`), `POST /admin/manual-credits/:uuid/approve`, `POST /admin/manual-credits/:uuid/reject` (`reason`), `GET /admin/manual-credits/report?month=AAAA-MM[&format=csv]` (total e quebra por administrador).
- **Aviso ao usuário:** push "Você recebeu R$ X da Correct" depois de concluir (se falhar, o crédito continua valendo).
- **Conferência** (`reconciliation-report`): `CREDITO_MANUAL_SEM_EXTRATO_COMPLETO` (erro) e `CREDITO_MANUAL_PENDENTE_VELHO` (info, mais de 3 dias).
- **Telas:** painel admin, botão "Creditar carteira" no usuário (com confirmação) e página "Créditos manuais" (lista, aprovar/recusar, relatório CSV do mês). App: o extrato mostra "Crédito da Correct" (precisa do app atualizado; sem isso aparece como "Movimentação").
- **Ainda em aberto:** ajuste de **débito** para corrigir um crédito errado (hoje se corrige com o saque do usuário) e a forma de abastecer o saldo da conta da Correct quando entra dinheiro por fora do sistema.
- Testes: `src/tests/e2e/Payments/manual-credit.e2e-spec.ts`.

## 16. Saque da carteira Correct (2026-12-29)

O usuário do app tira dinheiro da carteira Correct pedindo um saque por Pix. **O pagamento é manual**: a API do banco só recebe dinheiro, então o financeiro da Correct faz o Pix pelo internet banking e marca o pedido como pago no painel admin. Regras confirmadas em `docs/pagamentos/processos-manuais.md`, seção 3.

- **Tabela** `wallet_withdrawals` (valor em centavos > 0, tipo e chave Pix, status `REQUESTED` / `PAID` / `REJECTED` / `CANCELLED`, prazo `due_at`, quem decidiu e quando, motivo da recusa, comprovante no bucket privado). O banco garante **um único pedido `REQUESTED` por usuário** (índice parcial), além da trava na aplicação.
- **Pedido** (`POST /app-user/withdrawals`: `amount_cents`, `pix_key_type`, `pix_key`, `incoming_pin`): confere PIN (mesmo limite de tentativas dos pagamentos), usuário ativo, mínimo R$ 10,00, máximo R$ 1.000,00 por saque e R$ 2.000,00 por dia (conta pedidos em aberto e pagos, dia de Brasília), um pedido em aberto por vez. Numa transação: **debita a carteira Correct só se houver saldo** (extrato `WITHDRAWAL_REQUESTED`, negativo) e cria o pedido. Avisa o financeiro no Slack.
- **Chave Pix:** tipo CPF precisa ser o CPF do próprio usuário; e-mail, telefone e chave aleatória têm só o formato validado (o admin confere antes de pagar).
- **Prazo mostrado:** 2 dias úteis (pedido de fim de semana ou depois das 18h conta do próximo dia útil; feriados não entram).
- **Pagar** (`POST /admin/withdrawals/:uuid/pay`, arquivo `file` PDF/JPG/PNG até 5 MB): só se ainda estiver Solicitado; guarda quem pagou, quando e o comprovante; usuário recebe push. O dinheiro **já tinha saído** da carteira no pedido, então não há novo lançamento na carteira.
- **Recusar** (`POST /admin/withdrawals/:uuid/reject`, `reason`) e **cancelar pelo usuário** (`POST /app-user/withdrawals/:uuid/cancel`): só se ainda estiver Solicitado; na mesma transação o valor volta à carteira (extrato `WITHDRAWAL_REVERSED`, positivo). Pagar x recusar ao mesmo tempo: só um vale; o dinheiro nunca some nem duplica.
- **Consulta:** `GET /app-user/withdrawals` (histórico e limites) e `GET /admin/withdrawals?status=`.
- **Conferência** (`reconciliation-report`): `SAQUE_SEM_EXTRATO_COERENTE` (erro: falta reserva, falta devolução de recusado/cancelado, devolução em pedido solicitado/pago, pago sem comprovante) e `SAQUE_ATRASADO` (info: passou do prazo).
- **Telas:** painel admin, menu "Saques" (copiar chave, marcar como pago com comprovante, recusar com motivo); app, botão "Sacar por Pix" na carteira Correct, com histórico e cancelamento. Extrato do app mostra os novos eventos (precisa do app atualizado).
- **Ainda em aberto:** o saque tira dinheiro do banco, então a conferência de caixa (etapa 5) deve considerar saques pagos; saque do saldo de **parceiro** não existe; avaliação jurídica/BACEN de guardar saldo e permitir saque (lembrete ao usuário).
- Testes: `src/tests/e2e/Payments/wallet-withdrawal.e2e-spec.ts`.

## 17. Conferência de caixa (2026-12-29)

**Rotina diária do financeiro:** abrir no painel admin o menu **Caixa**, digitar o saldo atual da conta no banco (Sicredi) e clicar em "Conferir caixa". Não há integração com o banco nem leitura de extrato: o saldo é digitado.

**Saldo esperado** (`computeExpectedBalance`, só leitura, tudo em uma transação) = carteiras e pré-pago dos usuários (inclui a carteira Correct) + contas dos parceiros + créditos de parceiro a liberar (saldo − gasto, status PENDING) + conta da Correct + saques pedidos e não pagos (REQUESTED) + pedidos com entrega em custódia (HELD) **−** o que os empregadores ainda devem (faturas PENDING/OVERDUE + consumo do ciclo atual do pós-pago, que é limite vigente − saldo).
- Saque pago e fatura paga não entram como parcela: o dinheiro já saiu/entrou e os saldos refletem isso.
- A tela mostra cada parcela, para o financeiro entender de onde veio o número.

**Resultado:** `diferença = banco − esperado`. Zero = "Fechou". Diferente de zero: registra, avisa o canal do Slack de alertas administrativos (`SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS`) e o financeiro **explica a diferença uma única vez** (10 a 500 caracteres).
- **Cobertura** = saldo do banco − o que se deve a terceiros (o saldo esperado sem a conta da Correct, já com o pós-pago a receber descontado). Negativa = o banco não cobre o que é de usuários e parceiros: é o alarme principal. Calculada na hora a partir das parcelas guardadas (não é coluna). O Slack é avisado se houver diferença **ou** cobertura negativa (com destaque 🚨).
- Cada conferência fica guardada (tabela `cash_reconciliations`: saldo do banco, esperado, diferença, parcelas, quem conferiu, data, explicação). **Nunca é editada nem apagada.** Pode haver mais de uma por dia (a de hoje é a que vale; a última fica no topo do histórico). Data no futuro é recusada; dia anterior pode ser informado.
- A tela avisa quando a conferência de hoje (horário de Brasília) ainda não foi feita.
- Tarifas do banco e saídas fora do sistema precisam virar lançamento de despesa na conta da Correct, senão a diferença persiste (explicar na tela até lançar).
- O consumo do pós-pago conta só benefícios **ativos** (o inativo nunca foi ativado: saldo 0 com limite cadastrado não é consumo). Consumo de benefício já bloqueado/cancelado no ciclo corrente fica fora da conta até a fatura do ciclo; explicar a diferença se aparecer.
- **Limitação conhecida:** o consumo do ciclo atual usa o limite vigente do ciclo; se o ciclo atual tiver ajustes de limite no meio, a parcela acompanha o limite em vigor.

**Rotas:** `POST/GET /admin/cash-reconciliations`, `POST /admin/cash-reconciliations/:uuid/explain` (só administrador Correct).
**Testes:** `src/tests/e2e/Payments/cash-reconciliation.e2e-spec.ts` (valida cada parcela com números conhecidos, validações, Slack, explicação única, histórico).
**Depois (quando houver API do banco):** trocar o saldo digitado pelo automático e comparar a lista de Pix recebidos.

## 18. Lançamentos manuais na conta da Correct (2026-12-30)

**Para quê:** a conferência de caixa (seção 17) só fecha se o sistema souber do que aconteceu só no banco. Este lançamento registra tarifas, impostos, rendimentos e dinheiro que entrou fora do sistema. Tela: painel admin, menu **Caixa**, seção "Lançamentos na conta da Correct".

**Regras**
- **Saída** (diminui a conta da Correct): tarifa bancária, imposto, custo de serviço/fornecedor, outra saída. Grava no extrato da conta como `SERVICE_COST`.
- **Entrada** (aumenta a conta): depósito fora do sistema, rendimento, devolução do banco, outra entrada. Grava no extrato como `MANUAL_ADJUSTMENT`.
- Valor > 0 e até R$ 1.000.000,00; descrição de 10 a 300 caracteres; dia do banco opcional (padrão hoje, não pode ser futuro).
- A tela pede confirmação antes de gravar. Só administrador Correct.
- **Nunca editado nem apagado.** Para corrigir, faz-se um lançamento contrário. O extrato da conta aponta para o lançamento (`related_entry_uuid`).
- **A saída pode deixar a conta negativa** (diferente do crédito manual): o banco já cobrou e o sistema precisa refletir. A conta negativa aparece na cobertura da conferência de caixa.
- **Sem segundo administrador** (decisão minha, a confirmar): o controle é a própria conferência de caixa. Inflar a conta sem dinheiro no banco aparece no mesmo dia como falta e dispara alerta no Slack. Se quiser aprovação acima de um valor, igual ao crédito manual, é uma extensão.
- **Entrada não é recarga de usuário nem pagamento de fatura.** Esses têm fluxo próprio; usar este lançamento só para o que não passa por eles.

**Rotas:** `POST/GET /admin/correct-account-entries`. **Tabela:** `correct_account_entries` (migration `20261230100000_correct_account_entries`).
**Testes:** `src/tests/e2e/Payments/correct-account-entries.e2e-spec.ts` (inclui: lançar a tarifa faz a conferência de caixa voltar a fechar).
