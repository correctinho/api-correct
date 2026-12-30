# Referência da API

[Índice](README.md)

Gerada a partir de `src/routes/`: 227 declarações de rota. Não há prefixo de versão. Corpos de requisição e respostas não estão descritos aqui; consulte os DTOs de cada caso de uso em `src/modules/`.

## Autenticação

| Acesso | Como enviar |
| --- | --- |
| Admin Correct, Empresa, Usuário do app | `Authorization: Bearer <JWT>`, um segredo por público |
| `x-api-key` | cabeçalho `x-api-key` (integração interna) |
| Segredo de cron | cabeçalho `x-cron-secret` ou `Authorization: Bearer` |

"Sem middleware" (40 rotas, contando webhooks) significa que a declaração da rota não aplica autenticação. Algumas são públicas por natureza (login, cadastro); outras estão apontadas em [segurança e riscos](seguranca-e-riscos.md).

Além das rotas abaixo, `src/app.ts` publica `/`, `/docs` (Swagger, incompleto), `/images` e `/debug-sentry`.

## Administração Correct

Arquivo: `src/routes/CorrectAdmin/correct-admin.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/admin/debug/execute-billing-job` | sem middleware |
| POST | `/admin` | Admin Correct (só administrador) |
| POST | `/seller` | Admin Correct |
| GET | `/admin/users?page=1` | Admin Correct (só administrador) |
| PATCH | `/admin/users/:uuid` | Admin Correct (só administrador) |
| PATCH | `/admin/users/:uuid/password` | Admin Correct (só administrador) |
| PATCH | `/admin/users/:uuid/status` | Admin Correct (só administrador) |
| POST | `/login` | sem middleware |
| GET | `/admin/profile` | Admin Correct |
| GET | `/admin/account` | Admin Correct |
| GET | `/admin/partners` | Admin Correct |
| GET | `/admin/employers` | Admin Correct |
| GET | `/admin/employers/:id` | Admin Correct |
| GET | `/admin/business/:uuid` | Admin Correct |
| GET | `/admin/transactions` | Admin Correct |
| PATCH | `/admin/business/:uuid/approve` | Admin Correct |
| PATCH | `/admin/business/:uuid/resend-access` | Admin Correct |
| GET | `/admin/invoices` | Admin Correct |
| PATCH | `/admin/invoices/:uuid/pay` | Admin Correct |
| PATCH | `/admin/invoices/:uuid/due-date` | Admin Correct (ajusta o vencimento de fatura em aberto) |
| POST | `/app-user/withdrawals` | App (pede saque da carteira Correct: `amount_cents`, `pix_key_type`, `pix_key`, `incoming_pin`) |
| GET | `/app-user/withdrawals` | App (histórico, limites e se há pedido em aberto) |
| POST | `/app-user/withdrawals/:uuid/cancel` | App (cancela enquanto Solicitado; valor volta) |
| POST | `/admin/correct-account-entries` | Admin Correct (lança tarifa/imposto/entrada que aconteceu só no banco: `direction` EXPENSE\|ENTRY, `reason`, `amount_cents`, `description`, `reference_date` opcional) |
| GET | `/admin/correct-account-entries` | Admin Correct (lista paginada dos lançamentos) |
| POST | `/admin/cash-reconciliations` | Admin Correct (conferência de caixa: `bank_balance_cents`, `reference_date` opcional; calcula o saldo esperado, grava a diferença e avisa o Slack se houver) |
| GET | `/admin/cash-reconciliations` | Admin Correct (histórico paginado + se a conferência de hoje já foi feita) |
| POST | `/admin/cash-reconciliations/:uuid/explain` | Admin Correct (explica uma diferença, uma única vez: `note`) |
| GET | `/admin/withdrawals` | Admin Correct (lista, filtro `status`) |
| POST | `/admin/withdrawals/:uuid/pay` | Admin Correct (marca pago; arquivo `file` = comprovante do Pix) |
| POST | `/admin/withdrawals/:uuid/reject` | Admin Correct (recusa com motivo; valor volta) |
| POST | `/admin/manual-credits` | Admin Correct (credita a carteira Correct de um usuário; acima de R$ 5.000 aguarda outro admin) |
| GET | `/admin/manual-credits` | Admin Correct (lista, filtro `status`) |
| POST | `/admin/manual-credits/:uuid/approve` | Admin Correct (outro admin aprova e o dinheiro se move) |
| POST | `/admin/manual-credits/:uuid/reject` | Admin Correct (recusa com motivo) |
| GET | `/admin/manual-credits/report` | Admin Correct (relatório do mês `?month=AAAA-MM`, `&format=csv`) |
| GET | `/admin/invoices/:uuid/proofs` | Admin Correct (comprovantes enviados pela empresa, com link temporário) |
| PATCH | `/admin/invoice-proofs/:uuid/reject` | Admin Correct (recusa comprovante com motivo) |
| POST | `/business/invoices/:uuid/proofs` | Empregador, Financeiro (envia comprovante: PDF/JPG/PNG até 5 MB) |
| GET | `/business/invoices/:uuid/proofs` | Empregador, Financeiro (status dos comprovantes da fatura) |
| PATCH | `/admin/companies/:uuid/invoice-due-days` | Admin Correct (prazo da fatura, por empresa) |
| PATCH | `/admin/partners/:uuid/fees` | Admin Correct |
| GET | `/admin/dashboard/stats` | Admin Correct |
| PATCH | `/admin/business/:uuid/contract-signed` | Admin Correct |
| PATCH | `/admin/business/:uuid/manual-payment` | Admin Correct |
| GET | `/admin/business/:uuid/contract-pdf` | Admin Correct |
| GET | `/admin/mass-registrations` | Admin Correct |
| POST | `/admin/mass-registrations/:uuid/process` | Admin Correct |
| GET | `/admin/mass-registrations/:uuid/download` | Admin Correct |
| PUT | `/admin/mass-registrations/:uuid` | Admin Correct |

Usuários desativados (`correct_admin.is_active = false`) não fazem login e têm o token recusado. A plataforma tem uma única linha em `correct_account`: o cadastro de administrador não cria outra, e o banco recusa a segunda.

Antes de aplicar a migration `correct_admin_active_and_single_account` em um banco, confira quantas contas existem. Com mais de uma, a migration falha:

```sql
select a.uuid, a.balance, a.created_at, count(h.uuid) as lancamentos
from correct_account a
left join correct_account_history h on h.correct_account_uuid = a.uuid
group by a.uuid order by a.created_at;
```

**Central de Transações (`GET /admin/transactions`).** Os totais de `meta.financial_summary` somam apenas transações com status `success`; com o filtro `status` diferente de `success`, ficam zerados. `total_partner_net` e, por linha, `partner_net_amount` mostram o repasse ao parceiro (campo `partner_credit_amount`), só para vendas (`POS_PAYMENT`, `POS_OFFLINE_PAYMENT`, `ECOMMERCE_PAYMENT`); nos demais tipos (recargas, adesão) o valor é `null`. `net_price` continua sendo o valor pago pelo usuário depois dos descontos, e não o repasse. `GET /admin/sales/:transaction_uuid/details` traz o mesmo valor em `financials.partner_net_amount`, em centavos.

**Aprovar empresa (`PATCH /admin/business/:uuid/approve`).** O `admin_email` é validado (formato de e-mail) antes de qualquer gravação; inválido devolve 400 `E-mail inválido` e nada é criado. Para empregadores (`empregador`, `empregador_comercio`), só administradores aprovam (operador recebe 403 `Somente administradores podem aprovar empregadores.`; a aprovação de parceiros continua liberada a operadores), e a aprovação é recusada com 400 enquanto houver benefício pós-pago (`Item.item_category = pos_pago`) sem `cycle_end_day` em `employer_item_details`. A senha temporária tem 12 caracteres (maiúscula, minúscula e número, sem caracteres ambíguos), gerada com `crypto.randomInt`, e o login do usuário administrador é gravado em minúsculas.

**Aprovar recarga pré-paga** (`POST /business/recharge-orders/approve`) passa a marcar também a transação `COMPANY_PRE_PAID_RECHARGE` ligada ao pedido (mesmo `provider_tx_id`) como `success`, junto com o pedido `PAID`.

## Agendamento de serviços

Arquivo: `src/routes/ServiceScheduling/serviceScheduling,routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/service-scheduling` | Usuário do app |
| GET | `/service-scheduling/provider/pending` | Empresa |
| PATCH | `/service-scheduling/:requestId/suggest-slots` | Empresa |
| GET | `/service-scheduling/my-requests` | Usuário do app |
| PATCH | `/service-scheduling/:requestId/confirm` | Usuário do app |
| GET | `/service-scheduling/provider/scheduled` | Empresa |

## Assinaturas

Arquivo: `src/routes/Subscriptions/subscriptions.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/subscription-plan` | Admin Correct |
| GET | `/subscription-plan` | Admin Correct |
| PUT | `/subscription-plan/:uuid` | Admin Correct |
| POST | `/admin/user-subscription/cancel` | Admin Correct |
| GET | `/admin/app-users/:user_info_uuid/subscriptions` | Admin Correct (só administrador) |
| POST | `/user-subscription/pix` | Usuário do app |
| POST | `/user-subscription/correct-balance` | Usuário do app |
| POST | `/user-subscription/cancel` | Usuário do app |
| GET | `/app-user/programs` | Usuário do app |
| GET | `/app-user/my-subscriptions` | Usuário do app |
| GET | `/app-user/subscription-plans` | Usuário do app |

## Benefícios da empresa, recargas e faturas

Arquivo: `src/routes/BusinessItemDetails/business-item-details.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/admin/recharge-orders` | Admin Correct |
| POST | `/business/item/details/correct` | Admin Correct |
| PATCH | `/business/item/details/correct` | Admin Correct |
| PATCH | `/business/item/benefit-group/value/correct` | Admin Correct |
| GET | `/business/item/details/:id/correct/` | Admin Correct |
| GET | `/business/item/details/correct/:business_info_uuid/` | Admin Correct |
| GET | `/business/item/details` | Empresa |
| GET | `/business/item/details/:id/employer` | Empresa |
| GET | `/business/item/details/:id/collaborators` | Empresa |
| GET | `/business/orders/list/:item_uuid` | Empresa |
| POST | `/business/orders/:order_uuid/upload-receipt` | Empresa |
| POST | `/business/recharge-orders/approve` | Admin Correct |
| GET | `/business/item/details/:employer_item_details_uuid/consumption` | Empresa |
| POST | `/internal/webhooks/postpaid-rollover` | `x-api-key` |
| GET | `/business/invoices` | Empresa |

## Benefícios do usuário (UserItem)

Arquivo: `src/routes/AppUserItem/app-user-item.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/user-item/employer` | Empresa |
| GET | `/user-item/all/employer` | Empresa |
| PATCH | `/user-item/activate` | Empresa |
| PATCH | `/user-item/activate/batch` | Empresa |
| PATCH | `/user-item/employer/limit` | Empresa |
| PATCH | `/user-item/employer` | Empresa |
| GET | `/user-item/employer/preview-recharge/:item_uuid` | Empresa |
| POST | `/user-item/employer/recharge-order` | Empresa |
| GET | `/benefit-groups/available-members` | Empresa |
| GET | `/user-item` | Usuário do app |
| GET | `/user-item/all` | Usuário do app |
| GET | `/app-user/account/history` | Usuário do app |

## Cadastro e onboarding de empresas

Arquivo: `src/routes/BusinessFirstRegister/business-register.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/business/register` | público, com limite por IP; devolve `access_token` |
| POST | `/business/register/correct` | Admin Correct |
| GET | `/business/check/:document` | público, com limite por IP; devolve só status e e-mail mascarado |
| POST | `/business/access-link` | público, com limite por IP e por documento; envia o link por e-mail |
| GET | `/business/:uuid/contract` | Token de cadastro ou empresa dona |
| POST | `/business/:uuid/sign-contract` | Token de cadastro ou empresa dona |
| GET | `/business/:uuid/onboarding-fee` | Token de cadastro ou empresa dona |
| POST | `/business/:uuid/onboarding-pix` | Token de cadastro ou empresa dona, com limite por empresa |

O token de cadastro vale 24 horas e é assinado com `SECRET_KEY_TOKEN_BUSINESS_REGISTRATION`. O link do e-mail usa `REGISTRATION_FRONTEND_URL`.

## Catálogo de benefícios

Arquivo: `src/routes/benefits/benefits.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/benefit/:uuid` | sem middleware |
| GET | `/benefits` | sem middleware |
| POST | `/benefit` | Admin Correct |
| PUT | `/benefit/:uuid` | Admin Correct |
| POST | `/benefit/custom` | Admin Correct |

## Clube de vantagens

Arquivo: `src/routes/BusinessClub/business-club.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/app-user/business-club/home-programs` | Usuário do app |
| GET | `/app-user/business-club/search` | Usuário do app |
| GET | `/app-user/business-club/program/:uuid/branches` | Usuário do app |
| GET | `/app-user/business-club/partner/:uuid/details` | Usuário do app |

## Contas (empresa)

Arquivo: `src/routes/Accounts/accounts.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/business/admin/credits` | Empresa; permissão: finances |

## Dados da empresa e parceiros

Arquivo: `src/routes/CompanyData/company-data.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| PUT | `/business/info/correct` | Admin Correct |
| PUT | `/business/info/company` | Empresa; somente administrador da empresa |
| GET | `/business/info` | Empresa |
| GET | `/partners/category` | Usuário do app |
| GET | `/partners/filter` | Usuário do app |
| GET | `/partners/list` | Usuário do app |
| GET | `/partner/app-user` | Usuário do app |
| GET | `/partner/branch` | Usuário do app |
| GET | `/partner/seller` | Admin Correct |
| POST | `/partner/config` | Admin Correct |
| GET | `/partner/config` | Empresa |
| PUT | `/partner/config` | Empresa; permissão: marketing |

## Dashboards

Arquivo: `src/routes/Dashboard/dashboard.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/employer/dashboard` | Empresa |
| GET | `/partner/dashboard` | Empresa; permissão: finances |

## E-commerce

Arquivo: `src/routes/Ecommerce/ecommerce.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/ecommerce/category` | Admin Correct |
| GET | `/ecommerce/category` | sem middleware |
| GET | `/ecommerce/categories` | sem middleware |
| POST | `/ecommerce/product/no-image` | Empresa; permissão: marketing |
| POST | `/ecommerce/product` | Empresa; permissão: marketing |
| POST | `/ecommerce/product/:product_uuid/images` | Empresa; permissão: marketing |
| GET | `/ecommerce/business/:business_info_uuid/products` | sem middleware |
| GET | `/ecommerce/business/products` | Empresa; permissão: marketing, sales |
| GET | `/ecommerce/product/ean/:ean` | Empresa; permissão: marketing, sales |
| GET | `/ecommerce/product/:product_uuid` | sem middleware |
| PATCH | `/ecommerce/product/:product_uuid/delete` | Empresa; permissão: marketing |
| PUT | `/ecommerce/product/:productId` | Empresa; permissão: marketing |
| PATCH | `/ecommerce/product/:productId/images/delete` | Empresa; permissão: marketing |
| POST | `/ecommerce/cart/item` | Usuário do app |
| PATCH | `/ecommerce/cart/item/:itemId` | Usuário do app |
| DELETE | `/ecommerce/cart/item/:itemId` | Usuário do app |
| GET | `/ecommerce/user/carts` | Usuário do app |
| GET | `/ecommerce/cart/:cartId` | Usuário do app |
| POST | `/ecommerce/cart/:uuid/quote-freight` | Usuário do app |
| GET | `/address/reverse` | sem middleware |
| POST | `/ecommerce/cart/checkout` | Usuário do app |
| GET | `/ecommerce/mega-promotions/home-feed` | Usuário do app |
| POST | `/ecommerce/mega-promotions/:productUuid/dispatch-push` | sem middleware |

## Endereço da empresa

Arquivo: `src/routes/CompanyAddress/company-address.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| PUT | `/company-address` | Empresa |
| PUT | `/company-address/correct` | Admin Correct |

## Eventos em tempo real (SSE)

Arquivo: `src/routes/SSERoute/sse.route.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/transactions/:transactionId/subscribe` | sem middleware |

## Grupos de benefícios

Arquivo: `src/routes/Groups/groups.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/business-admin/group` | Empresa |
| PUT | `/business-admin/group` | Empresa |
| GET | `/business-admin/groups` | Empresa |
| GET | `/business-admin/group` | Empresa |
| POST | `/benefit-groups/sync-members` | Empresa |

## Jobs agendados

Arquivo: `src/routes/Cron/cron.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/cron/subscriptions/expire` | Segredo de cron |
| POST | `/cron/subscriptions/grace-period` | Segredo de cron |
| POST | `/cron/invoices/generate` | Segredo de cron |
| POST | `/cron/invoices/mark-overdue` | Segredo de cron (marca faturas vencidas; chamar depois de generate) |
| POST | `/cron/transactions/cancel-abandoned` | Segredo de cron |
| POST | `/cron/run-all-daily` | Segredo de cron |

## Jogos

Arquivo: `src/routes/Games/game.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/games/:slug/ranking` | sem middleware |
| GET | `/games/:slug/me` | Usuário do app |
| POST | `/games/score/user` | Usuário do app |
| PATCH | `/profile/user/gamertag` | Usuário do app |
| POST | `/score/business` | Empresa |
| GET | `/business/:slug/me` | Empresa |

## Ramos de atividade

Arquivo: `src/routes/branch/branch.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/branch/:uuid` | sem middleware |
| GET | `/branch` | sem middleware |
| POST | `/branch` | Admin Correct |
| PUT | `/branch/:uuid` | Admin Correct |
| GET | `/branches/available` | sem middleware |
| PATCH | `/branch/:uuid/benefits` | Admin Correct |

## Suporte (tickets)

Arquivo: `src/routes/Support/support.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/tickets` | Empresa, app ou admin |
| GET | `/tickets` | Empresa, app ou admin |
| GET | `/tickets/:id` | Empresa, app ou admin |
| POST | `/tickets/:id/messages` | Empresa, app ou admin |
| PATCH | `/tickets/:id/close` | Empresa, app ou admin |

## Termos e contratos

Arquivo: `src/routes/Terms/terms.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| GET | `/terms/active/:type` | sem middleware |
| POST | `/terms/generate-business-contract/:business_info_uuid` | Admin Correct |
| GET | `/terms/pending/:business_info_uuid` | Admin Correct |

## Transações, Pix e transferências

Arquivo: `src/routes/Transactions/transactions.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/pos-transaction` | Empresa; permissão: sales, finances |
| GET | `/pos-transaction/app-user` | Usuário do app |
| POST | `/pos-transaction/processing` | Usuário do app |
| GET | `/pos-transaction/business/:transactionId` | Empresa |
| GET | `/pos-transaction/:transactionId/status` | Empresa |
| POST | `/pos-transaction/business/processing` | Empresa; permissão: finances |
| GET | `/transaction/receipt` | sem middleware |
| GET | `/transaction/:transactionId/download` | sem middleware |
| GET | `/transactions/:transactionId/subscribe` | sem middleware |
| POST | `/transaction/pix/charge/app-user` | Usuário do app |
| POST | `/transaction/pix/charge/app-user/mocked` | Usuário do app |
| POST | `/webhooks/sicredi-pix` | sem middleware |
| POST | `/app-user/activate-token` | Usuário do app |
| GET | `/app-user/offline-tokens` | Usuário do app |
| POST | `/app-user/transation/offline-token` | Empresa; permissão: sales, finances |
| PATCH | `/transactions/:transaction_uuid/cancel` | Empresa; permissão: sales, finances |
| GET | `/tei/recipient/:cpf` | Usuário do app |
| POST | `/tei/transfer` | Usuário do app |
| POST | `/tei/transfer/internal` | Usuário do app |
| GET | `/business/sales` | Empresa; permissão: sales, finances |
| POST | `/business/sales/:transaction_uuid/cancel` | Empresa; permissão: finances |
| POST | `/admin/sales/:transaction_uuid/cancel` | Admin Correct |
| GET | `/admin/sales/:transaction_uuid/details` | Admin Correct |
| GET | `/cart/:cart_uuid/payment-methods` | Usuário do app |

## Usuário do aplicativo

Arquivo: `src/routes/AppUser/app-user.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/app-user` | sem middleware |
| POST | `/login-app-user` | sem middleware |
| GET | `/app-user` | Usuário do app |
| POST | `/app-user/transaction-pin` | Usuário do app |
| POST | `/app-user/verify-email` | sem middleware |
| POST | `/app-user/resend-verification-email` | sem middleware |
| POST | `/app-user/forgot-password` | sem middleware |
| POST | `/app-user/reset-password` | sem middleware |
| GET | `/app-user/document/:document` | sem middleware |
| POST | `/app-user/info` | Usuário do app |
| GET | `/app-user/info` | Usuário do app |
| POST | `/app-users-by-correct` | Admin Correct |
| GET | `/business-admin/app-users` | Empresa |
| GET | `/app-user/business-admin` | Empresa |
| POST | `/app-user/business-admin` | Empresa |
| POST | `/app-user/business-admin/:employee_uuid/dismiss` | Empresa |
| POST | `/app-user/address` | Usuário do app |
| GET | `/app-user/address` | Usuário do app |
| PUT | `/app-user/address` | Usuário do app |
| POST | `/app-user/document-validation` | Usuário do app |
| POST | `/app-user/document-validation/e2e-test` | Usuário do app |
| GET | `/admin/app-users?page=1` | Admin Correct (só administrador) |
| GET | `/admin/app-users/:document` | Admin Correct (só administrador) |
| GET | `/admin/app-users/:user_info_uuid/documents` | Admin Correct (só administrador) |
| PATCH | `/admin/app-users/document-validation/:user_info_uuid` | Admin Correct (só administrador) |
| POST | `/app-user/mass-registration` | Empresa |

`GET /admin/app-users` devolve 15 usuários por página, do cadastro mais recente ao mais antigo, com `meta` (`total_records`, `current_page`, `limit`, `total_pages`). O detalhe por CPF inclui `employments` e `benefits` (saldo em centavos).

## Usuários da empresa

Arquivo: `src/routes/CompanyUser/company-user.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/business/admin/correct` | Admin Correct |
| POST | `/business/admin/login` | sem middleware |
| POST | `/business/admin/verify-2fa` | sem middleware |
| POST | `/business/admin/resend-2fa` | sem middleware |
| GET | `/business/admin/details` | Empresa |
| POST | `/business/admin/refresh-token` | Empresa |
| PUT | `/company-admin` | Empresa; somente administrador da empresa |
| PATCH | `/company-user` | Empresa; somente administrador da empresa |
| POST | `/business/admin/register/user` | Empresa; somente administrador da empresa |
| GET | `/business/admin/details/user` | Empresa; somente administrador da empresa |
| GET | `/company-users` | Empresa; somente administrador da empresa |
| PATCH | `/company-user/delete` | Empresa; somente administrador da empresa |
| POST | `/confirm-password` | Empresa |
| GET | `/business/admin/account` | Empresa; permissão: finances |
| GET | `/business/account/history` | Empresa; permissão: finances |
| POST | `/business/auth/forgot-password` | sem middleware |
| POST | `/business/auth/reset-password` | sem middleware |

## Webhooks

Arquivo: `src/routes/webhooks.routes.ts`

| Método | Caminho | Acesso |
| --- | --- | --- |
| POST | `/taximachine`<br>`/webhooks/taximachine` | validação própria |
| POST | `/webhooks/slack/events`<br>`/slack/events`<br>`/webhooks/slack/actions`<br>`/slack/actions`<br>`/webhooks/slack/interactivity`<br>`/slack/interactivity` | validação própria |
