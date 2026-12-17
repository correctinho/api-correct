# Mega App x API

[Índice](../README.md)

Análise em 16/12/2026, `megapp-correct` e `api-correct` na branch `main`. Feita por leitura do código, seguida de um teste local parcial.

## Resultado geral

As chamadas do app à API correspondem a rotas existentes, com o método correto. Pagamento por QR Code, PIN, transferências e cobrança Pix enviam os campos esperados.

## Problemas

| # | Impacto | Problema | Onde |
| --- | --- | --- | --- |
| 1 | Médio | A notificação de resposta do suporte usa o ID de autenticação, mas o app se registra no OneSignal com o ID do `UserInfo`. O usuário não deve receber o aviso | API: `create-ticket.controller.ts` grava `appUserId`; app: `AuthContext.tsx` usa `userData.uuid` |
| 2 | Baixo | A confirmação de pagamento prevê mostrar o cashback, mas a API não envia esse campo | API: `get-pos-transaction-by-appuser.usecase.ts`; app: `TransactionConfirmationModal.tsx` |
| 3 | Baixo | Não há verificação automática após gerar um Pix (adicionar saldo ou assinar): a tela não avisa que o pagamento foi confirmado | `AddMoneyModal.tsx`, `SubscriptionPlanDetailPage.tsx` |
| 4 | Baixo | No Pix de assinatura, o app espera `pix_copy_paste` e `payment_uuid`, que a API não envia. Funciona porque `pix_qr_code` traz o copia e cola | `services/api.ts` |
| 5 | Informativo | A busca de CEP usa `api-cep-gamma.vercel.app`, um serviço próprio da Correct, separado desta API | `AddressPage.tsx`, `CartDetailsModal.tsx` |
| 6 | Baixo | Na tela inicial, as setas do carrossel de promoções aparecem por cima do cabeçalho ao rolar a página | Tela `/home` |

## Teste local

Login, criação do PIN, Home, Carteira, Perfil e a entrada do Business Club funcionaram com a API local; as chamadas observadas responderam com sucesso. O OneSignal falha em `localhost` porque só aceita o domínio de produção. Pagamento, Pix, cadastro e envio de documentos não foram testados.

## Rotas de usuário que o app não chama

`GET /app-user`, `GET` e `PUT /app-user/address`, `GET /user-item`, `GET /partners/category`, `GET /partners/list`, `GET /partner/branch`, `POST /ecommerce/cart/checkout` (checkout ainda não pronto) e as rotas de teste.

## Não conferido

Os campos de resposta do Business Club, jogos, carrinho, agendamento e chamados não foram comparados um a um.
