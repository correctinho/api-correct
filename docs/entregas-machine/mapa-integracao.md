# Entregas (Machine / TaxiMachine): o que existe e o que falta

Referência das rotas: `referencia-api.md`. Coleção completa: `colecao-postman.json`. Fonte: https://documenter.getpostman.com/view/30402848/2s9YkgDkKa

Contexto de negócio (decisão do dono do produto): por enquanto a compra é presencial, sem compra online e sem tela de pedidos. A entrega entra depois; o botão "Confirmar Pagamento" do Mega App hoje só mostra o endereço da loja e deveria se chamar "Ver detalhes".

## O que já existe
- `src/infra/providers/deliveries/TaxiMachineProvider/`: cotar (`estimarSolicitacao`), abrir entrega (`abrirSolicitacao`) e gerenciar webhooks (cadastrar, listar, atualizar, apagar).
- `modules/Ecommerce/Carts/usecases/quote-cart-freight`: cotação de frete do carrinho (o app tem o fluxo desligado por flag).
- `modules/Ecommerce/Checkout/.../process-cart-payment`: cobra o carrinho e, se houver frete, chama o provedor.
- Webhook: `POST /taximachine?token=...` (`routes/webhooks.routes.ts`) e `process-taximachine-webhook`.
- Tabela `deliveries` (status, `external_delivery_id`) e `ecommerce_orders`.

## Diferenças entre o código e a documentação

**Resolvido na etapa A1 (commit `2467108`):** itens 1, 2, 4 e 5 abaixo, e o item 3 ajustado para o formato `partida` da documentação (falta confirmar na homologação). Os itens 6 a 10 continuam pendentes.
1. **Formato do webhook desatualizado.** O código lê `payload.id` e `payload.status`. O formato atual envia `request_id`, `status_code`, `status_label`, `event_id`, `stop_id` e `links`. A Machine avisa que o formato antigo será desativado e que é preciso cadastrar o webhook de novo.
2. **O id da entrega nunca é salvo.** O checkout chama `createDelivery`, recebe o `id_mch` e o descarta. `deliveries.external_delivery_id` fica vazio e o webhook não acha a entrega.
3. **Corpo de `abrirSolicitacao`.** O código manda `coleta` com campos `*_coleta`. A documentação usa `partida` com `endereco`, `bairro`, `cidade`, `estado`, `lat`, `lng`. Confirmar em homologação qual está certo.
4. **Status não tratados.** Faltam `E` (em andamento), `S` (em espera), `AP` (chegou ao local), `ER` (parada entregue), `L`, `R` e `U`. O pedido nunca vai para `IN_TRANSIT`, e o enum `DeliveryStatus` não tem esses valores.
5. **Idempotência.** O `event_id` do webhook serve para ignorar eventos repetidos, e hoje não é usado.
6. **Cancelamento.** Não há chamada a `cancelar`. Se a entrega for cancelada, o pedido vira `CANCELED`, mas nada estorna o valor ao usuário.
7. **Variáveis de ambiente.** O código lê `TAXIMACHINE_USER` e `TAXIMACHINE_PASSWORD`, que não estão no `.env.example`.
8. **Webhook sem registro automático.** Os métodos existem, mas nada os chama; o cadastro hoje seria manual.
9. **Categoria.** A estimativa é feita por categoria de entregador; o código não escolhe categoria.
10. **Ambiente de testes.** A Machine tem homologação (`api-vendas.taximachine.com.br`), onde nada é real. Usar para tudo antes da produção.

## Perguntas de negócio em aberto
- Quem paga o frete e como: o usuário, no mesmo pagamento da compra? A forma de pagamento da corrida hoje é `F` (faturado), ou seja, a Correct paga a Machine depois.
- Para onde vai o dinheiro do frete (o repositório de checkout credita o frete em outra conta).
- Se a entrega falhar, é cancelada ou nenhum entregador aceitar: estorna o pedido inteiro?
- O parceiro precisa confirmar o pedido antes de o entregador ser chamado?
- Código de confirmação de entrega e link de rastreio (`obterLinkRastreio`): mostrar ao usuário?

## Motivo do cancelamento (`motivo_id`): investigado em 2026-12-24
Coleção do Postman do usuário (47 requisições, mesma da documentação pública) lida por inteiro:
- **Não existe rota que liste os motivos.** `POST /cancelar` pede `motivo_id` (inteiro) e a Machine responde com o erro 26 "Motivo do cancelamento não encontrado" se o número não existir.
- O único número que aparece é `motivo_id: 7` num **exemplo** de corpo. Não há explicação do que significa; não usar sem confirmação.
- Outros erros do cancelamento: 25 "Solicitação não encontrada". Só cancela corrida que não foi finalizada, cancelada ou não atendida.
- No webhook de formato antigo, o bloco `cancelamento` traz `cancelada_por` (P passageiro, M condutor, C central) e `motivo` (texto): os motivos existem na central, mas como cadastro interno.
- **Como obter:** perguntar ao suporte da Machine ou ver na central (cadastro de motivos de cancelamento). Depois colocar o número em `DELIVERY_CANCEL_REASON_ID`.

## Assinatura do webhook (descoberta)
A documentação de webhooks traz a seção "Assinatura de validação": cabeçalhos `Signature-V2` (HMAC-SHA-512 dos dados enviados com a chave da API) e `Signature` (obsoleto). A seção não diz exatamente **o que** entra no cálculo (corpo bruto ou campos). Hoje só validamos o `?token=` da URL. Perguntar à Machine o cálculo exato e validar a assinatura quando houver homologação (`req.rawBody` já está disponível na API).
