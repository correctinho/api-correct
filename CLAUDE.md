# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Backend API (Express + TypeScript + Prisma/PostgreSQL) for Correct: benefits, payments (incl. Pix), employer invoicing, e-commerce and support, serving Correct admins, company users (employers/partners) and app users. Domain messages, comments and logs are mostly in Portuguese.

## Setup

`prisma/` is a **git submodule** (`correctinho/prisma-repo`) holding the schema, migrations and the Jest e2e environment (`prisma/prisma-test-environment.ts`). If it is empty, nothing Prisma-related or e2e works:

```sh
git submodule update --init
npm install                      # postinstall runs `prisma generate`
docker network create correct_net  # compose declares it as external
npm run docker:up                # Postgres (host port 5434), Redis, MinIO, Loki, API
```

Env vars go in `.env` (see `.env.example`, which does not list all of those read in `src/`).

## Commands

| Task | Command |
| --- | --- |
| Dev server (port 3333) | `npm run dev` |
| Type-check and compile to `dist/` | `npm run build` (or `npx tsc --noEmit` to only check) |
| Migrate + regenerate client | `npm run prisma` |
| Unit tests (`*.spec.ts`), watch | `npm test` |
| E2E tests (`*.e2e-spec.ts`), watch | `npm run test:e2e` |
| Only `src/tests/e2e/`, watch | `npm run test:e2e:new` |

The test scripts use `--watch`. For one-off or single-file runs, call Jest directly:

```sh
npx jest -c jest.unit.config.ts path/to/file.spec.ts
npx jest -c jest.unit.config.ts path/to/file.spec.ts -t "test name"
npx jest -c jest-e2e.config.ts --runInBand path/to/file.e2e-spec.ts
```

- `npm run dev` sets `NODE_ENV=development` with POSIX syntax, so on Windows run it from Git Bash with npm's `script-shell` set to bash, or use the container.
- Jest transpiles with SWC and does not type-check; `tsc` also excludes `*.spec.ts`/`*.test.ts`.
- There is no lint script. Prettier config: 4 spaces, single quotes, semicolons (existing files are inconsistent).
- TypeScript is `strict` but with `strictNullChecks: false`.
- `npm install` rewrites `yarn.lock` (`package-lock.json` is also tracked). Don't include that change unless intended.
- As of 2026-12-16, `tsc --noEmit` passes but the unit suite already has failures (49 of 340 tests, 23 of 63 suites), including imports of missing files and outdated mocks. Compare against that baseline before blaming a change.

### E2E tests

Work only in `src/tests/e2e/` (run with `npm run test:e2e:new`). The files in `src/routes/__tests__/` are kept as reference: don't delete, extend or fix them.

### E2E database

`prisma/prisma-test-environment.ts` builds the connection from `DATABASE_USER`, `_PASS`, `_HOST`, `_PORT` and `_NAME` in `.env.test` (by default the compose Postgres on port 5434, which must be running). For each test file it creates a `test_<uuid>` schema with `prisma db push` and drops it afterwards.

`DATABASE_*` variables already set in the shell take precedence over `.env.test`, so check that they don't point at a real database before running e2e tests.

## Architecture

### Request flow

`src/server.ts` (Sentry is imported first) → `src/app.ts` → `src/routes/index.ts`, which mounts one router per area from `src/routes/<Area>/`. There is no path prefix: each router declares full paths. A new router must be added to `routes/index.ts`.

`npm run dev` and Vercel (`vercel.json`) both use `server.ts`. The `*.original.ts` and `*.websocket.ts` files beside it are not what those run.

A route applies auth middleware, then calls a prebuilt controller: `await fooController.handle(req, res)`.

### Module / use-case layout

Code lives in `src/modules/<Context>/`, with `entities/`, `repositories/` (interface at the top, Prisma class under `implementations*/`) and `usecases/` (also spelled `useCases/`). Each use-case folder is:

- `*.usecase.ts`: business logic; depends only on repository/provider interfaces and throws `CustomError(message, statusCode)`
- `*.controller.ts`: reads `req`, instantiates the use case, maps errors to a response
- `index.ts`: composition root, which `new`s the concrete implementations and exports the controller used by routes
- `dto/`, `__tests__/`: unit tests pass `jest.fn()` mock repositories to the use case

Dependency injection is this manual wiring. `src/container.ts` only holds a storage instance and is not the general mechanism. Changing a repository interface also means updating the hand-written mocks in specs.

`modules/Invoices` and `modules/business` differ: they use `domain/`, `application/`, `infra/` and `presentation/` layers.

Controllers commonly catch errors themselves and return `{ error: message }`. Errors that reach `error.middleware.ts` get `{ status, message, requestId }`, and only those with a `statusCode` keep their message. In a controller's `catch`, use `res.status(err.statusCode || 500)`: errors other than `CustomError` usually have no `statusCode`.

### Shared building blocks

- `src/@shared/`: `ValueObject`, the `Uuid` value object (entities and many repository methods take `Uuid`, not strings; use `.uuid` for the raw value), domain events.
- `src/infra/providers/`: external services behind interfaces (storage, Pix/Sicredi, mail, push, Slack, AI/Bedrock, document validation, TaxiMachine deliveries). The production storage implementation is Cloudflare R2, including in variables still named `supabase*`. Fake implementations exist for storage, AI and document validation.
- `src/infra/databases/prisma.config.ts`: the shared `prismaClient`. Import it instead of creating new clients.

### Authentication

Three separate JWT audiences, each with its own secret, token class (`infra/shared/crypto/token/`) and middleware (`infra/shared/middlewares/`):

- `correctIsAuth` → `req.correctAdmin`
- `companyIsAuth` → `req.companyUser`; follow with `requireRole([...])` for permission checks (admins and `all` pass)
- `appUserIsAuth` → `req.appUser`
- `supportIsAuth` accepts any of the three

### Jobs and webhooks

Jobs live in `modules/CronJobs/` and implement `ICronJob`. They are triggered two ways, so register a new one in both: `infra/cron/cron.config.ts` (in-process node-cron, only when `ENABLE_NODE_CRON=true`) and `routes/Cron/cron.routes.ts` (HTTP `/cron/*`, protected by `CRON_SECRET`). On the serverless Vercel deployment, don't rely on in-process cron; the HTTP routes are the way to trigger jobs there.

Inbound webhooks (TaxiMachine, Slack) are in `routes/webhooks.routes.ts`; the raw body is available as `req.rawBody` for signature checks. The Pix webhook is in the transactions router.
