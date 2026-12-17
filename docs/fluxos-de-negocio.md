# Fluxos de negócio

[Índice](README.md)

## Cadastro de empresa

A empresa se registra (sozinha ou pelo admin), assina o contrato e paga a taxa de adesão por Pix. A confirmação do pagamento muda o status para `pending_approval`; o admin então aprova e libera o acesso.

No cadastro público, quem acabou de se cadastrar segue direto para o contrato. Quem volta depois informa o documento e recebe no e-mail cadastrado um link válido por 24 horas. A API valida CNPJ ou CPF, CPF do responsável, e-mail, telefone, CEP, UF e número do endereço; o cadastro feito pelo admin não passa por essas regras.

Status possíveis: `pending_approval`, `pending_contract`, `awaiting_payment`, `active`, `inactive`.

**Parceiro:** escolhe um ou mais ramos e um principal. Dele herda as taxas (administrativa sempre; marketing e marketplace se optar por vitrine e vendas pelo app) e os benefícios aceitos. O cadastro já cria a conta financeira com saldo zero. A validação de pagamento consulta a configuração do próprio parceiro, o que permite liberar benefícios fora do ramo.

**Empregador:** após a aprovação, o admin Correct ativa cada benefício com o dia de fechamento do ciclo e um valor de referência, o que cria o grupo padrão, e depois cria o acesso do administrador da empresa. No primeiro acesso, ele informa seus dados e troca a senha.

**Perfis da equipe:** administrador (acesso total e único que cria usuários), vendas (PDV), finanças (saldos, pagamentos e estornos) e marketing (catálogo e loja).

## Cadastro de usuário e validação de documentos

O usuário cria o login, informa dados pessoais e endereço e envia frente e verso do documento, selfie e selfie com documento. Os arquivos vão para o armazenamento e passam por validação automática (AWS Textract e Rekognition), com revisão pelo admin. Colaboradores também podem ser cadastrados pelo empregador, individualmente ou em massa por arquivo.

## Benefícios

- **Item**: um benefício do catálogo, pré-pago ou pós-pago; gratuito, programa ou produto.
- **EmployerItemDetails**: a configuração do item em uma empresa, incluindo o ciclo.
- **BenefitGroups**: grupos de colaboradores com valores diferentes.
- **UserItem**: a carteira do usuário naquele benefício, com saldo ou limite.

O item chamado `Correct` é a conta principal do usuário: recebe cashback e Pix e é usada em transferências e assinaturas.

**Grupos:** todo benefício ativo tem um grupo padrão, e o colaborador pertence a um só grupo por benefício. Mover para outro grupo transfere o vínculo. O valor do grupo é uma sugestão e pode ser ajustado por pessoa.

**Cadastro em massa:** o empregador envia uma planilha, e o admin Correct processa. Os benefícios da empresa entram inativos (menos o `Correct`) até o RH ativá-los.

**Pré-pago:** o pedido de recarga soma os valores dos grupos. Os saldos são creditados quando o Pix é confirmado ou quando o admin aprova o pedido após conferir o comprovante. O crédito é atômico e registra histórico.

**Pós-pago:** o usuário consome um limite. No fim do ciclo, o job diário gera a fatura do empregador e renova o limite. Também há a rota `POST /internal/webhooks/postpaid-rollover`, com `x-api-key`, para renovar por automação externa. O empregador consulta o consumo por colaborador no período, sem ver os estabelecimentos.

## Venda no ponto de venda

```mermaid
sequenceDiagram
    participant P as Parceiro
    participant API
    participant U as Usuário
    P->>API: POST /pos-transaction (valores)
    API-->>P: transaction_uuid (pendente)
    P->>API: assina eventos SSE
    U->>API: POST /pos-transaction/processing (benefício + PIN)
    API->>API: valida PIN, saldo e aceitação do benefício
    API->>API: divide o valor em uma transação de banco
    API-->>P: paymentConfirmed ou paymentFailed
```

Para criar a cobrança, o parceiro precisa estar ativo, não ser apenas empregador e ter configuração de taxas. Cobranças não pagas são canceladas pelo job após 30 minutos.

**Divisão do valor (pré-pago):** debita o benefício do usuário, credita o parceiro com o líquido, credita a Correct com a taxa e devolve o cashback ao item `Correct` do usuário, registrando o histórico das quatro contas.

**Pós-pago:** debita o limite, credita taxa e cashback e registra um crédito a liquidar para o parceiro (`PartnerCredit`).

### Data de liquidação do pós-pago

**Regra:** o parceiro recebe no dia 25 do segundo mês após o fechamento do ciclo do empregador, ou seja, um mês depois do mês seguinte ao fechamento.

Exemplo com corte no dia 19:

| Compra | Ciclo fecha em | Repasse |
| --- | --- | --- |
| 10/02 | 19/02 | 25/04 |
| 20/02 | 19/03 | 25/05 |

Os valores estão fixos em `src/utils/date.ts`; as variáveis `SETTLEMENT_*` não são usadas. O checkout do e-commerce ainda não informa o dia de corte (veja [segurança e riscos](seguranca-e-riscos.md)).

A liberação do crédito para o saldo do parceiro **não está implementada** nesta API.

## Pagamento entre parceiros (B2B)

`POST /pos-transaction/business/processing` (permissão de finanças). O parceiro paga com os créditos a receber, do vencimento mais próximo ao mais distante, e completa com saldo disponível se faltar. A parte paga com crédito gera um novo crédito para o vendedor, que ganha data nova (dia 25 do segundo mês após a compra) em vez de herdar a original; a parte paga com saldo é imediata.

## Token offline

Para pagar sem o app conectado, o usuário ativa 5 códigos de 6 caracteres, válidos por 30 dias, ligados a um benefício. Ativar para outro benefício revoga os anteriores. O parceiro digita o código e os valores. Funciona apenas com benefícios pré-pagos.

## Pix

A API cria a cobrança no Sicredi e grava a transação como pendente. O banco chama `/webhooks/sicredi-pix`, e o `txid` identifica a transação. Transações já processadas são ignoradas.

| Tipo | Efeito na confirmação |
| --- | --- |
| `CASH_IN_PIX_USER` | Credita o saldo do usuário |
| `SUBSCRIPTION_PAYMENT` | Ativa a assinatura e o benefício |
| `ONBOARDING_PIX` | Empresa passa a `pending_approval`; receita registrada |
| `COMPANY_PRE_PAID_RECHARGE` | Aprova o pedido de recarga |
| `CASH_IN_PIX_PARTNER` | **Não implementado** |

## Transferências (TEI)

Entre usuários do app (destinatário localizado por CPF) ou entre carteiras do próprio usuário, sempre em valor positivo e a partir da conta `Correct`.

## Assinaturas

Planos mensais, anuais ou de pagamento único. Com saldo Correct, a ativação é imediata e o aceite dos termos vigentes é registrado com IP e navegador. Com Pix, ativa na confirmação.

## E-commerce

> O checkout ainda não está pronto para uso. Os passos 3 e 4 descrevem o que o código prevê.

1. Usuário monta o carrinho de uma loja.
2. Cotação de frete na TaxiMachine, a partir do endereço de despacho; válida por 15 minutos por padrão.
3. Checkout com um benefício aceito pela loja; o valor inclui o frete.
4. A TaxiMachine informa o andamento por webhook; entrega concluída marca o pedido como `DELIVERED`.

## Estornos e cancelamentos

O parceiro (permissão financeira) e o admin podem estornar vendas concluídas; cobranças pendentes podem ser canceladas pelo parceiro.
