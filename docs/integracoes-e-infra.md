# Integrações e infraestrutura

[Índice](README.md)

## Serviços externos

| Serviço | Uso | Código | Variáveis |
| --- | --- | --- | --- |
| PostgreSQL | Dados | `infra/databases` | `DATABASE_URL` |
| Sicredi | Cobrança e confirmação Pix | `providers/PixProvider` | `SICREDI_*` |
| Cloudflare R2 | Arquivos públicos e privados | `providers/storage` | `R2_*` |
| AWS Textract e Rekognition | Validação de documentos | `providers/document-validator` | `AWS_*`, `REGION` |
| AWS Bedrock | Ranking de promoções | `providers/AIProvider` | `BEDROCK_MODEL_ID` |
| TaxiMachine | Frete e entregas | `providers/deliveries` | `TAXIMACHINE_*` |
| SMTP (Titan) | E-mails | `providers/MailProvider` | `MAIL_*` |
| OneSignal | Notificações push | `providers/PushNotificationProvider` | `ONESIGNAL_*` |
| Slack | Alertas e suporte | `providers/SlackProvider` | `SLACK_*` |
| n8n | Automações | `providers/NotifierProvider` | `N8N_MAIN_WEBHOOK_URL` |
| Catálogo EAN | Consulta por código de barras | `providers/ean-catalog` | `EAN_API_*` |
| Redis | Cache | `infra/redis` | `REDIS_URL` |
| Sentry | Erros e desempenho | `infra/sentry` | `SENTRY_DSN` |
| Geocodificação | Coordenadas de endereços | `utils/geocoder.ts` | `GOOGLE_MAPS_API_KEYS` |

**Documentação da TaxiMachine (Machine Delivery):** https://documenter.getpostman.com/view/30402848/2s9YkgDkKa (coleção Postman publicada; consulte antes de mexer em `providers/deliveries`, no webhook ou na cotação de frete).

Os caminhos `providers/` são relativos a `src/infra/`. Há implementações de armazenamento em MinIO e Supabase no código; o padrão em uso é o R2.

## Outras variáveis

| Grupo | Variáveis |
| --- | --- |
| Segredos de acesso | `SECRET_KEY_TOKEN_ADMIN`, `SECRET_KEY_TOKEN_COMPANY_ADMIN`, `SECRET_KEY_TOKEN_APP_USER`, `API_KEY`, `CRON_SECRET`, `JWT_SECRET_KEY` |
| Contas da plataforma | `CORRECT_ADMIN_WALLET_UUID`, `CORRECT_ITEM_UUID`, `MURALHA_ACCOUNT_UUID` |
| Frontends | `FRONTEND_URL`, `PARTNER_FRONTEND_URL`, `EMPLOYER_FRONTEND_URL`, `RECEIPT_VALIDATION_URL` |
| Regras | `FREIGHT_QUOTE_TTL_MINUTES`, `AWS_MIN_FACE_MATCH_SCORE` |
| Sem uso no código | `SETTLEMENT_DAY_OF_MONTH`, `SETTLEMENT_DELAY_MONTHS` |
| Execução | `NODE_ENV`, `ENABLE_NODE_CRON` |

O `.env.example` não lista todas. Uma busca por `process.env` em `src/` mostra o conjunto completo.

## Implantação

| Item | Situação |
| --- | --- |
| API | Vercel, plano gratuito |
| Banco | PostgreSQL na Neon |
| Frontends | Netlify |
| Produção | branch `main` |
| Homologação | branch `dev` (no PDV, `staging`) |

**Fluxo de publicação:** push em `dev`, teste no frontend de homologação e, depois de validado, pull request para `main`.

O repositório tem `vercel.json` (apontando para `src/server.ts`), `Dockerfile` (Node 18) e `docker-compose.yaml` (ambiente local). Não há pipeline de CI.

**Pontos de atenção:** o plano gratuito da Vercel é voltado a uso não comercial, o que vale confirmar nos termos atuais. Por ser serverless, o `node-cron` e o SSE em memória não são confiáveis ali.

**A confirmar:** quem aciona os jobs em produção, política de backup do banco e monitoramento além do Sentry.
