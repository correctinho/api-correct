# Fase A2: dinheiro em trânsito, confirmação da loja e estorno

Status: implementado e testado localmente (revisado; aguardando commit). Este documento é atualizado a cada passo (veja o "Diário" no fim).

## Decisões de negócio (confirmadas pelo dono do produto)
- O usuário paga o frete junto com a compra.
- O frete vai para a **Muralha** (parceiro de entregas que usa a Machine), conta indicada por `MURALHA_ACCOUNT_UUID`. Ele só pode ser creditado quando a entrega for **finalizada**.
- Antes disso o dinheiro fica em **trânsito** (custódia): sai do saldo do usuário, mas não entra em nenhuma conta de destino.
- A loja precisa **confirmar** o pedido em até **10 minutos**; sem confirmação, o pedido é cancelado e o usuário recebe tudo de volta.
- Se nenhum entregador aceitar, ou a entrega for cancelada, o pedido é estornado por inteiro.
- O prazo é controlado por uma rota de cron chamada pelo cron-job.org (a API roda na Vercel, sem cron interno).

## Escopo
Só pedidos **com frete** (entrega) passam por este fluxo. Compras com retirada no local (sem frete) continuam exatamente como hoje, liquidadas na hora.

## Estados do pedido (`ecommerce_orders.status`)
```
AWAITING_STORE_CONFIRMATION --loja confirma--> PREPARING --entregador sai--> IN_TRANSIT --finalizada--> DELIVERED
        |                                          |
        +--loja recusa / 10 min sem resposta-------+--entrega cancelada / ninguém aceita--> CANCELED (estorno total)
```
O motivo do cancelamento fica em `cancel_reason`: `STORE_REJECTED`, `STORE_TIMEOUT`, `DELIVERY_CANCELLED`, `NO_DRIVER_ACCEPTED`, `DISPATCH_FAILED`.

## Dinheiro: o que acontece em cada momento
Tabela `ecommerce_order_custody` (uma linha por pedido com frete), com status `HELD`, `RELEASED` ou `REFUNDED`. A **conta de trânsito** é a soma das linhas `HELD`; não há saldo separado para ficar fora de sincronia.

| Momento | Usuário | Parceiro | Plataforma | Muralha | Custódia | Transação |
| --- | --- | --- | --- | --- | --- | --- |
| Compra | debita total (produtos + frete) | nada | nada | nada | `HELD` (total) | `pending` |
| Entrega finalizada | recebe o cashback | recebe produtos menos taxa | recebe a taxa líquida | recebe o frete | `RELEASED` | `success` |
| Recusa, prazo, cancelamento | recebe o total de volta | nada | nada | nada | `REFUNDED` | `cancelled` |

Os valores de taxa, cashback e repasse são calculados na compra (como hoje) e guardados na transação; a liberação só os aplica. Ao estornar, o estoque dos produtos volta.

Tudo isso roda em transação de banco e é idempotente: liberar ou estornar um pedido que já foi liberado ou estornado não faz nada.

## Passos do fluxo
1. **Checkout** (com frete): cria pedido `AWAITING_STORE_CONFIRMATION` com `confirmation_deadline`, debita o usuário, cria a custódia e **não** chama a Machine.
2. **Loja confirma** (`POST /ecommerce/orders/:uuid/confirm`): se dentro do prazo, abre a corrida na Machine, guarda o `id_mch` e passa o pedido para `PREPARING`. Se a Machine falhar, o pedido continua aguardando e a loja pode tentar de novo até o prazo.
3. **Loja recusa** (`POST /ecommerce/orders/:uuid/reject`): estorno total.
4. **Cron** (`POST /cron/ecommerce/expire-orders`, a cada minuto): estorna pedidos `AWAITING_STORE_CONFIRMATION` com prazo vencido e pedidos `PREPARING` cuja entrega ninguém aceitou depois de `DELIVERY_ACCEPT_TIMEOUT_MINUTES` (cancelando a corrida na Machine).
5. **Webhook da Machine**: `F` (finalizada) libera o dinheiro; `C` (cancelada) estorna.

O prazo não depende do cron: uma confirmação depois do vencimento é recusada pela API na hora.

## Configuração (variáveis de ambiente)
| Variável | Para que serve | Padrão |
| --- | --- | --- |
| `MURALHA_ACCOUNT_UUID` | conta de negócio que recebe o frete | obrigatória para pedidos com frete |
| `DELIVERY_CONFIRMATION_MINUTES` | prazo da loja para confirmar | 10 |
| `DELIVERY_ACCEPT_TIMEOUT_MINUTES` | prazo para algum entregador aceitar, depois da confirmação | 20 |
| `DELIVERY_PROVIDER` | `fake` usa uma Machine simulada (testes e desenvolvimento); qualquer outro valor usa a Machine real | real |
| `DELIVERY_CANCEL_REASON_ID` | `motivo_id` enviado ao cancelar corrida na Machine | a definir com a Machine |

## Pontos em aberto (precisam de decisão ou de informação externa)
1. ~~Cashback do parceiro e conservação do dinheiro.~~ **Decidido (2026-12-24): a loja paga o próprio cashback.** O repasse da loja é `valor - taxa da plataforma - cashback da loja`, em todas as vendas (balcão e e-commerce). O cashback da loja tem teto: nunca passa do que ela recebe (`valor - taxa`). A plataforma continua pagando só os 20% da própria taxa. A conta fecha: `loja + plataforma + frete + cashback do cliente = total pago`. Na compra de exemplo (R$ 45,00 + frete R$ 8,00): loja R$ 41,20, plataforma R$ 1,24, Muralha R$ 8,00, cliente R$ 2,56.
   Junto foi corrigido o balcão (POS), que enviava o percentual de cashback na escala errada (virava ~1 centavo). Vendas antigas já gravadas não foram alteradas.
2. **`motivo_id` do cancelamento na Machine.** A documentação não lista os motivos; é preciso perguntar à Machine.
3. **Pedidos pós-pagos.** O checkout passa `employer_cutoff_day` indefinido; o crédito do parceiro no pós-pago não está resolvido (já era assim antes da A2).
4. **Homologação da Machine** ainda não existe; o fluxo é testado com a Machine simulada.

## Onde está cada peça
| O que | Arquivo |
| --- | --- |
| Tabelas e status novos | `prisma/schema.prisma` (migration `ecommerce_order_custody`) |
| Retenção do dinheiro na compra | `Checkout/repositories/implementations/ecommerce-checkout-prisma.repository.ts` |
| Liberar e estornar (idempotente) | `Ecommerce/Orders/services/order-settlement.ts` |
| Loja confirma ou recusa | `Ecommerce/Orders/usecases/` e rotas `POST /ecommerce/orders/:uuid/confirm` e `/reject` (papel `sales`) |
| Webhook libera ou estorna | `Deliveries/useCases/process-taximachine-webhook/` |
| Expirar pedidos | `CronJobs/Ecommerce/ExpireEcommerceOrdersJob.ts`, rota `POST /cron/ecommerce/expire-orders` (cabeçalho `x-cron-secret`), também no cron interno |
| Machine simulada | `infra/providers/deliveries/FakeDeliveryProvider.ts` e `DeliveryProviderSelector.ts` |
| Testes | `src/tests/e2e/Ecommerce/delivery-order-flow.e2e-spec.ts` (15 testes) e `taximachine-webhook.e2e-spec.ts` |

## O que o cron-job.org precisa chamar
`POST https://<api>/cron/ecommerce/expire-orders` a cada **1 minuto**, com o cabeçalho `x-cron-secret: <CRON_SECRET>`.

## Decisões de implementação
- A confirmação é "reservada" antes de chamar a Machine (mudança condicional no banco), para dois cliques não abrirem duas corridas. Se a Machine falhar, o pedido volta a aguardar e a loja tenta de novo (resposta 502).
- O evento do webhook, a atualização da entrega e a liberação/estorno do dinheiro rodam na **mesma transação**: se a liberação falhar, o evento não fica marcado como recebido e o reenvio da Machine é processado.
- O status `N` (nenhum entregador atendeu) conta como final e estorna, como o cancelamento.
- Pedidos antigos, sem custódia, continuam funcionando como antes no webhook (só mudam de status).
- O estorno só acontece depois que a Machine confirma o cancelamento da corrida (cron). Se ela recusar, tenta de novo no minuto seguinte.
- A conta da Muralha precisa existir (`MURALHA_ACCOUNT_UUID`). Sem ela a compra com frete é recusada com 503 **antes** de debitar o usuário. A criação da empresa e da conta da Muralha é manual (um admin precisa cadastrá-la).

## Bug anterior encontrado pelos testes
`PartnerConfigPrismaRepository.findByPartnerId` não carregava `dispatch_address_uuid`; toda compra com entrega seria recusada com "loja não configurou o endereço de despacho". Corrigido.

## Empresa de entregas (Muralha)
Cadastro por script, sem tela: `npm run seed:delivery-partner -- --document <CNPJ> --name "..." --email ... --phone ... --postal-code ... --line1 ... --line2 ... --neighborhood ... --city ... --state ..`
- Cria endereço, empresa (ativa, `is_delivery_provider = true`) e a conta de negócio; imprime `MURALHA_ACCOUNT_UUID` para o `.env`.
- Repetir é seguro (mesmo CNPJ devolve a mesma conta). Em banco que não é local exige `--allow-remote`.
- A flag `business_info.is_delivery_provider` tira a empresa da lista de lojas do app (`findPartnersByAppUser` e `findPartnersByBranch`).

## Revisão de código (code-review) e o que foi feito
| Achado | Tratamento |
| --- | --- |
| `DELIVERY_CANCEL_REASON_ID` vazio impediria cancelar corridas sem entregador e o dinheiro ficaria retido | A corrida **não é aberta** se a variável não estiver configurada (a loja vê erro 502 e o pedido segue aguardando) |
| Recusar e confirmar ao mesmo tempo poderia estornar um pedido já despachado | O estorno confere e trava o status do pedido; se mudou, tudo é desfeito (`NOT_ALLOWED`). Teste e2e cobre |
| Falha ao gravar o id da corrida depois de aberta | 3 tentativas e alerta no log com os dados para ajuste manual (risco residual abaixo) |
| Data do crédito pós-pago usava a data da entrega | Passou a usar a data da compra. O dia de corte do empregador continua não informado (ponto 3) |
| `DELIVERY_PROVIDER=fake` poderia ir para produção | O simulado é ignorado quando `NODE_ENV=production` |
| Cancelamento na Machine ok, estorno falha, e o cancelamento repetido é recusado | Aceito: o cancelamento gera o evento `C` no webhook, que estorna. Observar nos logs |

### Riscos residuais conhecidos
- **Corrida aberta mas não registrada** (falha de banco logo após a Machine responder): o pedido fica `PREPARING` sem id e o cron não o enxerga. O alerta no log traz o id para correção manual. Uma varredura automática precisa de um identificador que a Machine deduplique; perguntar se `id_externo` (enviado com o uuid do pedido) serve para isso.
- **Tempo esgotado ao abrir a corrida** na Machine que na verdade a criou: o pedido volta a aguardar e a loja poderia confirmar de novo, gerando corrida duplicada. Mesmo ponto de idempotência com a Machine.
- Sem aviso ao usuário e à loja (push/e-mail) em confirmação, recusa ou estorno: fica para a fase de telas.

## Diário de desenvolvimento
- 2026-12-24: desenho escrito.
- 2026-12-24: migration da custódia aplicada no banco **local**; retenção no checkout, liberação/estorno, confirmação/recusa pela loja, cron de expiração e webhook integrado.
- 2026-12-24: 14 testes e2e do fluxo passam; teste unitário do checkout atualizado; `tsc` sem erros. As 4 suítes unitárias que falham (11 testes) já falhavam antes (base do projeto).
- 2026-12-24: code-review executado (4 pontos importantes e 3 menores); corrigidos; 15 testes e2e do fluxo.
- Pendente: commit (primeiro o submódulo `prisma/`), aplicar a migration em produção junto com o usuário.
