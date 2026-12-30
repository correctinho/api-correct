# Checklist de deploy (o que sobe agora, com as entregas desligadas)

Estado em 2026-12-24. Regra do que sobe agora: **tudo vai para produção, mas as entregas ficam desligadas** (`DELIVERY_ENABLED` ausente ou `false`), porque a tela "Pedidos" do portal do parceiro ainda não existe e, com entregas ligadas, todo pedido seria cancelado e estornado em 10 minutos.

## O que está pronto para subir
- `prisma/` (submódulo): 4 commits novos, **5 migrations novas** (todas só acrescentam: tabelas novas, colunas opcionais, valores novos de enum).
- API `dev`: 13 commits (entregas/Machine, custódia, cashback pago pela loja, carrinho reaproveitado, avisos por e-mail, listagens).
- Painel admin `dev`: 3 commits. Portal do parceiro `dev`: 2 commits. Mega App `dev`: 12 commits.
- Empregador, PDV e cadastro de parceiro: nada novo.

## Ordem

### 0. Antes de qualquer coisa
- [ ] **Backup do banco de produção** (snapshot/branch no Neon). É o que permite voltar atrás.
- [ ] Conferir que `git status` está limpo nos repositórios (o `.gitignore` alterado, `.claude/` e `organizador-bugs/` não fazem parte do deploy).

### 1. Enviar o código ao GitHub (push), nesta ordem
1. [ ] `prisma/` (submódulo) primeiro.
2. [ ] API (`api-correct`): o commit aponta para o submódulo, que precisa já estar enviado.
3. [ ] Painel admin, portal do parceiro e Mega App (ordem livre, depois da API).
Enviar **não** publica nada se o deploy só acontece ao juntar `dev` em `main`. Se o deploy for automático ao enviar, siga a ordem do passo 2 antes de enviar a API.

### 2. Banco de produção: aplicar as migrations ANTES de publicar a API
- [ ] Em um terminal com as variáveis do banco de **produção** (`DATABASE_URL` e `DIRECT_URL`):
  - `npx prisma migrate status` → deve listar exatamente as 5 pendentes (se listar outras, parar e me chamar);
  - `npx prisma migrate deploy` (nunca `migrate dev` nem `db push` em produção).
- [ ] Conferir de novo com `npx prisma migrate status` ("Database schema is up to date").
- Por que antes: o código novo lê e grava colunas novas; com a API nova e o banco antigo, a compra no e-commerce quebraria. O contrário (banco novo, API antiga) é seguro, pois as migrations só acrescentam.
- As 5: `delivery_webhook_events`, `ecommerce_order_custody`, `business_is_delivery_provider`, `order_notification_markers`, `order_destination_address`.

### 3. Variáveis de ambiente na Vercel (API)
Com as entregas desligadas nada é obrigatório, mas deixe pronto:
- [ ] `DELIVERY_ENABLED` = `false` (ou não definir).
- [ ] `DELIVERY_PROVIDER` **não** definir (`fake` é ignorado em produção, mas não precisa existir).
- [ ] `CRON_SECRET` já existe? Se não, criar (valor longo e aleatório).
- [ ] Opcionais já: `PARTNER_FRONTEND_URL` (link no e-mail), `DELIVERY_ALERT_EMAIL`, `DELIVERY_REMINDER_MINUTES`.
- Só na ligação das entregas (passo 7): `TAXIMACHINE_USER`, `TAXIMACHINE_PASSWORD`, `TAXIMACHINE_WEBHOOK_SECRET`, `MURALHA_ACCOUNT_UUID`, `DELIVERY_CANCEL_REASON_ID`, `DELIVERY_CONFIRMATION_MINUTES`, `DELIVERY_ACCEPT_TIMEOUT_MINUTES`.

### 4. Publicar a API
- [ ] Juntar `dev` em `main` (pull request, como nas vezes anteriores) e esperar o deploy da Vercel terminar sem erro.
- [ ] **Avisar os parceiros antes**: a partir deste deploy, em toda venda (balcão, pagamento offline e e-commerce) o cashback do parceiro sai do repasse dele. As vendas passam a render menos para a loja.

### 5. Conferência logo após o deploy da API
- [ ] A API responde (login do admin funciona).
- [ ] `POST /cron/ecommerce/expire-orders` com `x-cron-secret` responde 200 (com entregas desligadas devolve zeros).
- [ ] `GET /ecommerce/orders/mine` com um usuário do app responde 200 e lista vazia.
- [ ] Uma venda real pequena no balcão e uma compra sem entrega no e-commerce (com valor baixo, por você), conferindo o repasse na conta do parceiro: valor da venda − taxa da plataforma − cashback do parceiro.
- [ ] Cotação de frete deve responder 503 "Entrega indisponível no momento" (prova que a chave está desligada).

### 6. Publicar os painéis e o app
- [ ] Painel admin, portal do parceiro e Mega App (`dev` → `main`), depois da API estável.
- [ ] Mega App: ainda não tem tela de endereço/frete/pedidos; o fluxo de entrega não aparece para o cliente, o que combina com as entregas desligadas.

### 7. Depois (não faz parte deste deploy): ligar as entregas
Só quando a fase B (tela Pedidos), a fase C (Mega App) e a Machine estiverem prontas:
- [ ] Machine: `motivo_id` de cancelamento, acesso de homologação, cadastro do webhook (e como validar a assinatura), `id_externo`.
- [ ] Rodar `npm run seed:delivery-partner -- ... --allow-remote` em produção, **com a gente junto**, e guardar o `MURALHA_ACCOUNT_UUID`.
- [ ] Variáveis do passo 3 (as de entrega), cadastro da rota do cron no cron-job.org (a cada 1 minuto: `POST /cron/ecommerce/expire-orders`).
- [ ] Por último, `DELIVERY_ENABLED=true`.

## Fase C (app do cliente): ordem do deploy
- O pagamento do carrinho (`POST /ecommerce/cart/checkout`) agora **exige o PIN de transação** e recusa cotação de frete com mais de 15 minutos (409). Versões antigas do Mega App não enviam o PIN e deixam de conseguir pagar carrinho.
- Hoje a retirada na loja não passa por esse endpoint (o pagamento é no balcão) e a entrega está desligada em produção, então o risco é baixo. Mesmo assim: publicar **o Mega App junto ou antes** da API, e só depois ligar `DELIVERY_ENABLED=true`.
- Quem nunca criou o PIN vê "Você ainda não criou o seu PIN de transação": o app já obriga a criar o PIN no login.

## Fase C2 (loja aceita e depois chama o entregador)
- **Nova migration** `order_courier_call` (colunas `preparation_deadline` e `courier_called_at` em `ecommerce_orders`): aplicar com `npx prisma migrate deploy` **antes** de publicar a API. É a 6ª migration das entregas. Ela só acrescenta colunas e marca como "entregador chamado" os pedidos que já tinham corrida.
- Commitar o submódulo `prisma/` primeiro e depois o commit da API com o ponteiro atualizado.
- Variável nova (opcional): `ECOMMERCE_PREPARATION_MINUTES` (padrão 60) = tempo que a loja tem, depois de aceitar, para chamar o entregador. Passou, o pedido é cancelado e o valor devolvido.
- Nova rota `POST /ecommerce/orders/:uuid/call-courier` (papel `sales`). A rota `/confirm` agora só **aceita** o pedido (não abre mais a corrida) e devolve `preparation_deadline`.
- Publicar o **portal do parceiro** junto com a API: o botão "Chamar entregador" só existe na tela nova.

## Se algo der errado
- Voltar o **código** (reverter o deploy na Vercel) é seguro: as migrations só acrescentam e o código antigo as ignora.
- Não apagar colunas/tabelas novas. Voltar o **banco** só pelo backup do passo 0, e só em último caso.
