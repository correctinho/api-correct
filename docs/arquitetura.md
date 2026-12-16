# Arquitetura

[Índice](README.md)

Monólito modular em TypeScript: Express para HTTP, Prisma sobre PostgreSQL.

## Fluxo de uma requisição

```mermaid
flowchart LR
    C[Cliente] --> A[app.ts: JSON, CORS] --> R[routes/Área] --> M[middleware de acesso] --> CT[Controller] --> U[Use case] --> RP[Repositório] --> DB[(PostgreSQL)]
    U --> P[Providers externos]
```

- `src/server.ts` carrega o Sentry, sobe o `app` e, se `ENABLE_NODE_CRON=true`, os jobs.
- `src/routes/index.ts` monta um roteador por área. Cada rota declara o caminho completo.
- `npm run dev` e o `vercel.json` usam `server.ts`. Os arquivos `*.original.ts` e `*.websocket.ts` não são executados por eles.

## Organização dos módulos

`src/modules/<Contexto>/` contém `entities/`, `repositories/` (interface e implementação Prisma) e `usecases/`. Cada caso de uso tem:

| Arquivo | Responsabilidade |
| --- | --- |
| `*.usecase.ts` | Regra de negócio; depende de interfaces |
| `*.controller.ts` | Lê a requisição e monta a resposta |
| `index.ts` | Instancia as implementações concretas (injeção manual) |

`modules/Invoices` e `modules/business` seguem outra divisão: `domain/`, `application/`, `infra/`, `presentation/`. Nem todo código segue o padrão: o webhook de entregas, por exemplo, usa o Prisma direto no caso de uso.

## Autenticação e autorização

Três públicos com JWT e segredos separados (`src/infra/shared/crypto/token/`):

| Middleware | Preenche |
| --- | --- |
| `correctIsAuth` | `req.correctAdmin` |
| `companyIsAuth` | `req.companyUser` |
| `appUserIsAuth` | `req.appUser` |
| `supportIsAuth` | aceita qualquer um dos três |

`requireRole([...])` restringe por permissão da empresa (`sales`, `finances`, `marketing`, entre outras); administradores e a permissão `all` passam. Há verificação em duas etapas no login de usuários da empresa.

## Erros

Regras de negócio lançam `CustomError(mensagem, status)`. Controllers respondem `{ error }` com `statusCode || 500`. O que escapa vai para `error.middleware.ts`, que responde `{ status, message, requestId }` e oculta a mensagem de erros sem status.

## Jobs

| Job | Agenda | Efeito |
| --- | --- | --- |
| `ExpireSubscriptionsJob` | 03:00 diário | Expira assinaturas e bloqueia os benefícios ligados |
| `ProcessGracePeriodJob` | 04:00 diário | Cancela itens agendados para cancelamento e sem saldo |
| `GenerateEmployerInvoicesJob` | 06:00 diário | Fecha ciclos pós-pagos, gera faturas e renova o ciclo |
| `CancelAbandonedPOSTransactionsJob` | a cada 30 min | Cancela cobranças pendentes há mais de 30 min |

Rodam por `node-cron` (`infra/cron/cron.config.ts`, que não registra o último) ou por HTTP em `/cron/*`. Em hospedagem serverless, usar as rotas HTTP. A produção está na Vercel; quem aciona essas rotas está **a confirmar**.

## Tempo real

O parceiro acompanha uma cobrança por SSE (`/transactions/:transactionId/subscribe`). As conexões ficam em memória (`infra/sse/sse.config.ts`), portanto não funcionam de forma confiável com mais de uma instância ou em serverless.
