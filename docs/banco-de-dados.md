# Banco de dados

[Índice](README.md)

PostgreSQL com Prisma. O schema e as migrações ficam no submódulo `prisma/` (repositório `correctinho/prisma-repo`), em `prisma/schema.prisma`, que é a fonte oficial de campos e tipos.

## Relações centrais

```mermaid
erDiagram
    BusinessInfo ||--o{ BusinessUser : tem
    BusinessInfo ||--o{ EmployerItemDetails : configura
    BusinessInfo ||--o{ BusinessAccount : possui
    BusinessInfo ||--o{ EmployerInvoice : recebe
    Item ||--o{ EmployerItemDetails : base
    Item ||--o{ UserItem : base
    UserInfo ||--o| UserAuth : acessa
    UserInfo ||--o{ UserItem : possui
    UserItem ||--o{ Transactions : origina
    BusinessInfo ||--o{ Transactions : recebe
    Transactions ||--o{ UserItemHistory : registra
    Transactions ||--o{ BusinessAccountHistory : registra
    Transactions ||--o{ CorrectAccountHistory : registra
```

## Modelos por domínio

| Domínio | Modelos |
| --- | --- |
| Administração | `CorrectAdmin`, `CorrectAdminBusiness`, `CorrectUserBusinessInfo`, `SystemConfig`, `LoginHistory` |
| Empresas | `BusinessInfo`, `BusinessUser`, `BusinessinfoBranch`, `BranchInfo`, `PartnerConfig`, `Address`, `Employee` |
| Pessoas | `UserInfo`, `UserAuth`, `UserDocumentValidation`, `MassRegistrationRequest` |
| Benefícios | `Item`, `BranchItem`, `BusinessInfoItem`, `EmployerItemDetails`, `EmployerItemRegisters`, `BenefitGroups`, `UserItem`, `UserItemHistory` |
| Pagamentos | `Transactions`, `OfflineToken`, `OfflineTokenHistory` |
| Financeiro | `BusinessAccount`, `BusinessAccountHistory`, `CorrectAccount`, `CorrectAccountHistory`, `PartnerCredit`, `PartnerCreditSpend`, `EmployerInvoice`, `BusinessOrder`, `BusinessOrderItem` |
| Assinaturas | `SubscriptionPlan`, `Subscription` |
| E-commerce | `Categories`, `Products`, `ProductHistory`, `EanProducts`, `Cart`, `CartItem`, `EcommerceOrder`, `EcommerceOrderItem`, `Delivery`, `BusinessRecommendation` |
| Agendamento | `ServiceRequest`, `RequestedWindow`, `SuggestedSlot`, `ConfirmedAppointment`, `ServiceReview` |
| Contratos e termos | `ContractInfo`, `BusinessContract`, `TermsOfService`, `TermAcceptance` |
| Comunicação | `UserNotification`, `BusinessNotification`, `Ticket`, `TicketMessage` |
| Jogos | `Game`, `GameScore` |

## Convenções

- Os fluxos de pagamento alteram o saldo junto com um registro de histórico, o que dá trilha de auditoria.
- Valores monetários são tratados em centavos nos cálculos; a unidade armazenada varia e deve ser conferida no repositório de cada fluxo.
- Há modelos sem relação declarada para algumas referências, então a integridade depende do código.

## Alterar o schema

`npm run prisma` roda `prisma migrate dev` e gera o client. Como o schema está em um submódulo, a migração precisa ser commitada lá e o ponteiro atualizado neste repositório.
