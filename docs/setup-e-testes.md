# Ambiente e testes

[Índice](README.md)

## Instalação

```sh
git submodule update --init      # schema e ambiente de testes
npm install                      # também gera o Prisma Client
docker network create correct_net
npm run docker:up                # Postgres (porta 5434), Redis, MinIO, Loki, API
```

Crie o `.env` a partir do `.env.example`. A API responde na porta 3333.

## Carga inicial do banco

Com o banco vazio, pela API:

1. Criar o primeiro admin Correct (`POST /admin`).
2. Cadastrar os benefícios (`POST /benefit`), incluindo o item `Correct`, e colocar o UUID dele em `CORRECT_ITEM_UUID`.
3. Cadastrar os ramos (`POST /branch`) com as taxas e os benefícios aceitos. As taxas são enviadas em percentual e gravadas multiplicadas por 10.000.

Ao proteger `POST /admin`, será preciso outro meio de criar o primeiro admin, como um script.

## Comandos

| Ação | Comando |
| --- | --- |
| Servidor de desenvolvimento | `npm run dev` |
| Checar tipos | `npx tsc --noEmit` |
| Compilar | `npm run build` |
| Migrar o banco | `npm run prisma` |
| Testes unitários (observando) | `npm test` |
| Um arquivo de teste | `npx jest -c jest.unit.config.ts caminho/arquivo.spec.ts` |
| Testes e2e | `npx jest -c jest-e2e-new.config.ts --runInBand` |

No Windows, `npm run dev` usa sintaxe POSIX: rode pelo Git Bash com `script-shell` do npm apontando para o bash, ou use o container.

## Testes e2e

Os testes em uso ficam em `src/tests/e2e/` (`npm run test:e2e:new`). Os de `src/routes/__tests__/` são mantidos apenas como referência.

A conexão vem das variáveis `DATABASE_*` do `.env.test`. Para cada arquivo é criado um schema temporário, apagado ao final. Variáveis já definidas no terminal têm prioridade: confira se não apontam para um banco real.

## Situação em 16/12/2026

A checagem de tipos passa. Nos unitários, 291 testes passam e 49 falham (23 de 63 suítes), por importações de arquivos inexistentes e mocks desatualizados. Os e2e não foram executados.
