# Visão geral

[Índice](README.md)

A API Correct é o backend único de uma plataforma de benefícios e pagamentos. Empresas empregadoras concedem benefícios aos colaboradores, que os gastam em estabelecimentos parceiros, presencialmente ou pelo e-commerce. A Correct administra a plataforma e retém taxas sobre as vendas.

## Atores

| Ator | Papel |
| --- | --- |
| Admin Correct | Aprova empresas, configura benefícios e taxas, acompanha faturas, valida documentos |
| Empregador | Cadastra colaboradores, define limites e grupos, faz recargas, paga faturas |
| Parceiro (lojista) | Vende no ponto de venda ou no e-commerce, gerencia produtos e agendamentos |
| Usuário do app | Usa benefícios, paga com PIN, faz Pix e transferências, assina programas |

Uma empresa pode ser empregadora, comércio, comércio autônomo ou empregadora e comércio.

## Aplicações que consomem a API

| Aplicação | Uso | Endereço de produção |
| --- | --- | --- |
| Credenciamento | Parceiro se cadastra sozinho | credenciamento.correct.com.br |
| Empregador | Colaboradores, benefícios, recargas | empregador.correct.com.br |
| Parceiros | Vendas, finanças, produtos, agendamentos | parceiros.correct.com.br |
| Mega App | Usuário final | megaapp.correct.com.br |
| PDV | Frente de caixa | pdv.correct.com.br |

## Linhas de produto

Segundo o material comercial:

- **Corporativos** (gratuitos no plano padrão): adiantamento salarial e convênio (pós-pagos); família (pré ou pós-pago); alimentação, refeição, viagem, vale presente e flexíveis (pré-pagos).
- **Programas** (assinatura): saúde e bem-estar, terapias, visão, odontologia, beleza, happy hour, gastronomia, artesanato, pet, educação e cultura, entre outros.
- **Correct Business Club**: clube com plano premium.

Preços e coberturas ficam no banco e no material comercial, e não são reproduzidos aqui.

```mermaid
flowchart LR
    AD[Admin Correct] --> API
    EMP[Empregador] --> API
    PAR[Parceiro] --> API
    APP[Usuário do app] --> API
    API[API Correct] --> DB[(PostgreSQL)]
    API --> SIC[Sicredi Pix]
    API --> R2[Cloudflare R2]
    API --> AWS[AWS: Textract, Rekognition, Bedrock]
    API --> TM[TaxiMachine]
    API --> MSG[E-mail, OneSignal, Slack]
```

## Módulos

| Área | O que faz |
| --- | --- |
| Cadastro e onboarding | Registro de empresas e pessoas, contrato, taxa de adesão por Pix, validação de documentos |
| Benefícios | Catálogo, benefícios por empresa, grupos, limites, recargas pré-pagas, ciclos pós-pagos |
| Pagamentos | Venda no ponto de venda, token offline, Pix, transferências, recibos, estornos |
| Financeiro | Contas da empresa e da plataforma, taxas, cashback, faturas do empregador |
| Assinaturas | Planos pagos com saldo ou Pix |
| E-commerce | Produtos, carrinho, frete, pedidos, entregas, promoções |
| Serviços | Agendamento entre usuário e parceiro |
| Relacionamento | Clube de vantagens, jogos, suporte por tickets, termos de uso |

## Porte do código

63 modelos e 37 enums no banco, cerca de 220 rotas, 29 migrações. Linguagem TypeScript sobre Node.js, com Express e Prisma.
