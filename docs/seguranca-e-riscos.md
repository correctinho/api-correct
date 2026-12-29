# Segurança e riscos

[Índice](README.md)

> **Confidencial.** Descreve falhas ainda não corrigidas. Não compartilhe fora de quem precisa e avalie não versionar este arquivo até a correção.

Levantamento por leitura do código em 16/12/2026. Não houve teste contra ambiente em execução; proteções fora do código (proxy, firewall, mTLS) estão **a confirmar**.

## Controles existentes

- JWT com segredos separados por público e permissões por usuário de empresa.
- Verificação em duas etapas para usuários de empresa.
- PIN de transação armazenado com hash.
- Webhook do Slack com verificação de assinatura; o da TaxiMachine com token.
- Rotas de cron e integração interna protegidas por segredo.
- Histórico das movimentações de saldo e registro de aceite de termos.
- Erros monitorados no Sentry.

## Crítico

| # | Problema | Onde | Correção sugerida |
| --- | --- | --- | --- |
| 1 | Corrigido na `dev`, falta publicar: a criação de administrador não exigia autenticação | `POST /admin` | Publicar e revisar os administradores existentes em produção |
| 2 | O webhook Pix não verifica a origem: quem souber o `txid` e o valor de uma cobrança pendente, como quem a criou, pode confirmá-la sem pagar | `POST /webhooks/sicredi-pix` | Autenticar a origem (mTLS ou segredo) e confirmar o Pix na API do Sicredi antes de creditar |
| 3 | O job de faturamento pode ser disparado sem autenticação | `GET /admin/debug/execute-billing-job` | Remover a rota |
| 4 | Credencial de banco hospedado aparece, comentada, em arquivo versionado | `.env.test` | Trocar a senha; limpar o histórico do Git |

| 5 | A pasta de documentos no Google Drive, incluindo um documento `.env`, pode ser lida por qualquer pessoa com o link | Google Drive | Restringir o acesso e trocar as chaves guardadas ali |

## Problemas funcionais com impacto financeiro

| Problema | Onde |
| --- | --- |
| Créditos pós-pagos nunca são liquidados: nada chama `settle()` nem move o valor para o saldo do parceiro | `PartnerCredit` |
| Checkout do e-commerce ainda não concluído, mas a rota está publicada. Antes de liberar: informar o dia de corte no pós-pago | `process-cart-payment.usecase.ts` |

## Alto

| # | Problema | Onde |
| --- | --- | --- |
| 6 | Rota de cobrança Pix simulada exposta junto das reais | `POST /transaction/pix/charge/app-user/mocked` |
| 7 | Disparo de push promocional sem autenticação | `POST /ecommerce/mega-promotions/:productUuid/dispatch-push` |
| 8 | Consulta por CPF revela situação cadastral sem autenticação | `GET /app-user/document/:document` |
| 9 | Recibo, PDF e eventos de transação acessíveis só pelo identificador | `/transaction/receipt`, `/transaction/:id/download`, `/transactions/:id/subscribe` |
| 10 | Não há limitação de tentativas na aplicação (login, PIN, código offline) | global |
| 11 | Códigos offline gerados com `Math.random`, que não é criptográfico | `activate-tokens-offline.usecase.ts` |
| 12 | Dependências com vulnerabilidades conhecidas: 112, sendo 22 críticas e 38 altas | `npm audit` |

## Médio e dívida técnica

- CORS liberado para qualquer origem e limite de corpo de 200 MB.
- Rotas de teste publicadas: `/debug-sentry` e `/app-user/document-validation/e2e-test`.
- Parte dos `catch` devolve a mensagem interna do erro ao cliente.
- Testes unitários falhando e ausência de CI.
- ~~Divisão do pagamento pré-pago em produção usa um método com sufixo `Test`~~ (corrigido em 2026-12-28: método renomeado para `processSplitPrePaidPayment` e o código morto, apagado).
- Cash-in Pix de parceiro não implementado.
- SSE em memória, incompatível com várias instâncias.
- `strictNullChecks` desativado.
- Swagger cobre um único caminho.
- Dois lockfiles (`package-lock.json` e `yarn.lock`).

## Ordem sugerida

Item 5 e itens 1 a 4 imediatamente, depois os problemas financeiros e os itens 6 a 9, depois limitação de tentativas e dependências.
