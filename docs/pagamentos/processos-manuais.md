# Processos manuais de dinheiro (regras confirmadas pelo dono do produto em 2026-12-28)

> Status: **regras confirmadas em 2026-12-28** (comprovante da fatura, saque e crédito manual). Ordem de implementação: atraso de fatura, comprovante da fatura, crédito manual, saque.
> Nada aqui está implementado ainda, exceto o que estiver dito como "já existe" ou marcado como feito na seção 7.

## 0. Quem é quem

- **Empregador**: empresa que nos contrata para oferecer benefícios aos colaboradores. Paga fatura (pós-pago) e recarga (pré-pago).
- **Parceiro**: empresa da rede que aceita pagamento com os benefícios. Recebe dinheiro (créditos, saldo da loja).
- **Usuário do app**: pessoa que usa o Mega App. Tem uma **carteira Correct** (benefício pessoal "Correct"). Um dono de parceiro também pode ser usuário do app.
- **Admin da Correct**: equipe da Correct no painel administrativo (vendedores não participam destes processos).

## 1. Princípios (valem para os três processos)

1. **Toda movimentação de valor tem extrato**: quem fez, quando, quanto, saldo antes e depois, motivo. Nada de alterar saldo sem linha de extrato.
2. **Nada é apagado nem editado**: erro se corrige com uma nova movimentação (estorno ou ajuste), que também tem extrato.
3. **Todo processo manual deixa um comprovante anexado** (arquivo) e o nome de quem conferiu.
4. **Cada pessoa vê só o que é dela**: o empregador vê as faturas e comprovantes da própria empresa; o usuário vê os próprios saques.
5. **Prazos e status sempre visíveis** para quem espera (empregador, usuário), para ninguém precisar perguntar "e o meu?".

## 2. Pagamento da fatura do empregador (manual)

**Já existe:** fatura com linhas, relatório PDF/CSV, vencimento por empresa (padrão 5 dias), status Pendente / Vencida / Paga / Cancelada, rotina que marca "Vencida" e avisa os admins, ajuste da data pelo admin, botão do admin "Confirmar pagamento".

**Importante:** o vencimento do sistema é **referência interna**. A cobrança de verdade é o boleto ou Pix que a Correct emite fora do sistema, e ele tem a sua própria data. Atraso aqui não negativa a empresa em órgão de crédito.

### Fluxo passo a passo

| # | Quem | O que faz |
| --- | --- | --- |
| 1 | Sistema | No fechamento do ciclo, gera a fatura (status Pendente) e define o vencimento. |
| 2 | Admin da Correct | Emite o boleto ou pede o Pix fora do sistema e, se a data do documento for diferente, ajusta o vencimento da fatura em Faturamento > "Alterar vencimento". |
| 3 | Empregador | Vê a fatura na aba Faturas, baixa o relatório (PDF/CSV) e paga o boleto/Pix. |
| 4 | Empregador | Clica em **"Enviar comprovante"** na fatura e anexa o arquivo. A fatura passa a mostrar "Comprovante enviado, em conferência". |
| 5 | Sistema | Avisa os admins no Slack: "Comprovante recebido: empresa X, fatura Y". |
| 6 | Admin da Correct | Confere o comprovante com o extrato bancário. Se estiver certo, **confirma o pagamento** (fatura vira Paga, com data e quem confirmou). Se estiver errado, **recusa com motivo** e o empregador é avisado para reenviar. |

**Regras confirmadas:**
- Arquivo aceito: PDF, JPG ou PNG, até 5 MB; até 3 comprovantes por fatura.
- O empregador pode reenviar enquanto a fatura não estiver paga.
- Só usuários da empresa com permissão **Financeiro** (ou o administrador da empresa) enviam comprovante.
- Pagamento parcial: **não existe** no sistema. Se o empregador paga a menos, o admin recusa o comprovante e combina o restante por fora; se o admin quiser, ajusta o valor com uma nota (fora do escopo por ora).
- Fatura atrasada: etapa 2 (aviso no painel e e-mail ao Financeiro da empresa, no dia seguinte ao vencimento e depois toda semana) e botão manual do admin para suspender compras novas do pós-pago da empresa. Bloqueio automático por atraso fica para depois, e exige cláusula no contrato.

## 3. Saque da carteira Correct (manual)

**Contexto:** a API do banco só permite **entrada** de dinheiro. O pagamento do saque é feito **fora do sistema**, pelo financeiro da Correct, por internet banking, para a chave Pix do próprio usuário.

### Fluxo passo a passo

| # | Quem | O que faz |
| --- | --- | --- |
| 1 | Usuário do app | Pede o saque no app: informa o valor e a chave Pix, confirma com o **PIN**. |
| 2 | Sistema | **Debita o valor da carteira na hora** (extrato "Saque solicitado") e cria o pedido com status **Solicitado**. O dinheiro fica reservado, o usuário não consegue gastá-lo de novo. |
| 3 | Sistema | Avisa os admins no Slack e mostra o pedido na lista de saques do painel admin. |
| 4 | Financeiro da Correct | Faz o Pix pelo internet banking. |
| 5 | Admin da Correct | Marca o pedido como **Pago** e anexa o comprovante do Pix (quem pagou e quando ficam registrados). O usuário recebe notificação no app. |
| 5b | Admin da Correct | Se não puder pagar (chave inválida, suspeita de fraude etc.), **recusa com motivo**: o sistema devolve o valor à carteira (extrato "Saque estornado") e avisa o usuário. |

**Regras confirmadas:**
- **Chave Pix**: só chave do **mesmo CPF** do dono da conta (evita lavagem e erro de digitação). Conferência feita pelo admin antes de pagar.
- **Valor mínimo** R$ 10,00 por saque; **máximo** R$ 1.000,00 por saque e R$ 2.000,00 por dia.
- **Taxa de saque**: nenhuma por ora.
- **Prazo de pagamento**: até **2 dias úteis** depois do pedido (o app mostra esse prazo antes de confirmar). Pedidos feitos fora do horário comercial contam a partir do próximo dia útil.
- **Um pedido em aberto por vez** por usuário (para não confundir).
- Usuário com cadastro **não aprovado** ou conta bloqueada não saca.
- O usuário vê no app o histórico dos saques com status (Solicitado, Pago, Recusado) e o comprovante do pago.
- Cancelamento pelo usuário: enquanto o pedido estiver **Solicitado**, o usuário pode cancelar e o valor volta com extrato.

**Fora do escopo por ora:** saque do saldo do **parceiro** (conta da loja). A estrutura de eventos de saque do parceiro existe no banco (`PAYOUT_REQUESTED` e `PAYOUT_PROCESSED`), mas o fluxo não está implementado. Quando for a vez dele, seguirá o mesmo desenho.

## 4. Crédito manual na carteira de um usuário (pelo admin)

**Para que serve:** a Correct precisa **pagar** alguém (por exemplo, um parceiro, que também é usuário do app, ou uma bonificação). O dinheiro sai da **conta da Correct** (administradora) e entra na **carteira Correct do usuário**.

### Fluxo passo a passo

| # | Quem | O que faz |
| --- | --- | --- |
| 1 | Admin da Correct | No painel admin, na tela do usuário, clica em **"Creditar carteira"**: valor, **motivo** (lista fixa) e **descrição/referência** (ex.: "Repasse de agosto, contrato 123"). |
| 2 | Sistema | Numa **única transação**: debita a conta da Correct e credita a carteira do usuário, **com extrato nos dois lados** (autor, motivo, descrição). |
| 3 | Sistema | Notifica o usuário no app ("Você recebeu R$ X da Correct"). |

**Regras confirmadas:**
- Só **administrador da Correct** (vendedor e operador não).
- **Motivo obrigatório**, de uma lista: Pagamento a parceiro, Bonificação, Correção de erro, Outro (com descrição obrigatória).
- **Descrição/referência obrigatória** (mínimo de texto) e valor **maior que zero**.
- **Teto por operação** R$ 5.000,00; acima disso, precisa de **segundo administrador** aprovando (aprovação em duas pessoas).
- A conta da Correct **não pode ficar negativa**: se não houver saldo, o sistema recusa.
- Só crédito na **carteira Correct do usuário** (nunca em benefício de empregador).
- **Não há edição nem exclusão**: engano se corrige com o saque do usuário, ou com um ajuste de débito (a definir), sempre com extrato.
- Relatório mensal de créditos manuais por admin (para conferência do financeiro).

## 5. O que muda no sistema (visão técnica resumida)

1. **Faturas**: novo registro de comprovantes da fatura (arquivo, enviado por, status Enviado/Conferido/Recusado, motivo, conferido por), rotas do empregador (enviar) e do admin (listar, confirmar, recusar), aviso no Slack, telas nos dois painéis. Reaproveita o modelo do comprovante de recarga.
2. **Saque**: nova tabela de pedidos de saque (status, valor, chave Pix, comprovante, quem pagou), novos tipos de evento no extrato da carteira (saque solicitado, saque estornado), rotas do app e do admin, telas no app e no painel admin. Todo débito e estorno é atômico e condicional.
3. **Crédito manual**: nova rota e tela do admin, novo tipo de evento no extrato (crédito manual) com autor e motivo, dupla escrituração (conta da Correct e carteira do usuário). A conciliação passa a conferir saque e crédito manual.
4. **Atraso de fatura**: aviso no painel do empregador, e-mail ao Financeiro da empresa e suspensão manual de compras novas do pós-pago (campo novo na empresa, conferido no momento da compra).
5. Cada item acima entra com testes e atualização desta documentação.

## 6. Decisões ainda em aberto

- Como corrigir um crédito manual enganoso (ajuste de débito), a definir quando o crédito manual for implementado.
- Saque do saldo do **parceiro** (conta da loja): fora do escopo por ora.
- Bloqueio **automático** por atraso de fatura: depende de cláusula no contrato.

## 7. Andamento

| Etapa | Situação |
| --- | --- |
| 1. Atraso de fatura (aviso no painel, e-mail ao Financeiro, suspensão manual) | feito (2026-12-29), ver seção 13 do mapa de fluxos |
| 2. Comprovante da fatura | feito (2026-12-29), ver seção 14 do mapa de fluxos |
| 3. Crédito manual pelo admin | feito (2026-12-29), ver seção 15 do mapa de fluxos |
| 4. Saque da carteira Correct | feito (2026-12-29), ver seção 16 do mapa de fluxos |
| 5. Conferência de caixa (sistema x conta Sicredi) | planejada, depois da etapa 4 (seção 8) |

## 8. Conferência de caixa: sistema x conta Sicredi (versão manual feita em 2026-12-29; ver mapa-fluxos, seção 17)

> Guia de uso para o financeiro: `guia-conferencia-diaria-caixa.md`.
> Decisão do dono do produto: não contar com API de extrato do banco. O financeiro digita o saldo todos os dias, como rotina de trabalho. Camadas 1, 3 (só com saldo digitado) e 4 abaixo estão feitas; a camada 2 (Pix recebidos) e a automação ficam para quando o banco liberar API.

**Objetivo:** garantir que o dinheiro que o sistema diz ter é o que existe no banco. Todo dia, uma conferência automática ou semiautomática, com alerta quando houver diferença.

**A conta que precisa fechar** (o saldo do banco NÃO é igual ao saldo da "conta da Correct" do sistema, que é só a receita da Correct):

> saldo da Sicredi = carteiras e pré-pago dos usuários + parceiros a receber + conta da Correct + dinheiro em trânsito (saques pedidos e ainda não pagos)

O pós-pago não tem dinheiro no banco até o empregador pagar a fatura.

**Camadas:**
1. **Interna (já existe, `src/scripts/reconciliation-report.ts`):** saldos batem com a soma dos extratos. A estender com a soma de tudo que o sistema deve.
2. **Entradas de Pix, automática:** lista de Pix recebidos no banco por período x créditos feitos pelo sistema. Alerta no Slack para Pix que está só de um lado. Depende da Sicredi liberar a listagem (padrão da API Pix do Banco Central).
3. **Caixa do dia:** o financeiro informa o saldo do banco (ou anexa o extrato OFX/CSV) no painel admin; o sistema calcula o saldo esperado e mostra a diferença e a lista do que a explica. Automática se a Sicredi liberar API de extrato/saldo.
4. **Histórico:** o resultado de cada dia fica guardado (saldo esperado, saldo do banco, diferença, quem conferiu) para auditoria.

**Cuidados:**
- Tarifas do banco e outras saídas fora do sistema viram lançamento de despesa na conta da Correct (`SERVICE_COST`), senão a conta nunca fecha.
- Pix em trânsito pode gerar diferença por algumas horas: o alvo é "diferença explicada igual a zero", não igualdade a cada minuto.
- O crédito manual (etapa 3) não mexe no banco (só troca de "balde" dentro do sistema). O saque pago (etapa 4) é a saída de dinheiro do banco.

**Perguntas para a Sicredi (pendentes):**
1. Existe API de **extrato e saldo** para a conta? Como contratar e qual o custo?
2. Podemos **listar os Pix recebidos por período** (consulta de Pix recebidos da API Pix)?
3. O dinheiro dos usuários e a receita da Correct ficam na **mesma conta** ou podemos ter contas separadas?
4. Há API para **enviar** Pix (saque e repasse a parceiros)? Hoje só usamos recebimento.
