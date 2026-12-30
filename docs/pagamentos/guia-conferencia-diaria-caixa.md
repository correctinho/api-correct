# Guia: conferência diária de caixa

**Quem faz:** o financeiro, que recebe acesso de administrador no painel (não há uma pessoa definida ainda; quem for escolhido usa o próprio login, e o ideal é ter um substituto com o mesmo acesso).
**Quando:** todo dia útil, no mesmo horário (sugestão a confirmar: início da manhã, antes de processar saques). Duração: uns 5 minutos.
**Onde:** painel admin, menu **Caixa**.

## Para que serve
Garantir que o dinheiro que o sistema diz que a Correct tem é o que existe no banco (Sicredi), e que o banco **cobre tudo o que é de usuários e parceiros**. O sistema não lê o banco: você digita o saldo.

## Passo a passo (dia normal)
1. Abra o internet banking da Sicredi e anote o **saldo atual da conta**.
2. No painel admin, abra **Caixa**. O topo diz se a conferência de hoje já foi feita.
3. Em "Nova conferência", digite o saldo do banco (ex.: `12.345,67`) e clique em **Conferir caixa**. Deixe o dia vazio para usar hoje.
4. Leia o resultado:
   - **Fechou** (diferença R$ 0,00): terminou.
   - **Diferença a explicar:** siga a seção abaixo.
5. Olhe também a linha **Cobertura**. Verde = o banco cobre o que é de terceiros. **Vermelho = o banco NÃO cobre: avise a direção (sócios) na hora, antes de pagar saques ou repasses.**

## Antes de digitar, deixe o sistema em dia
Registre o que já aconteceu no banco e o sistema ainda não sabe:
- **Saques:** todo saque que você já pagou por Pix precisa estar **marcado como pago** (menu Saques). Os ainda não pagos entram na conta sozinhos.
- **Tarifas, impostos, rendimentos, dinheiro que entrou por fora:** lance em **Caixa > Lançamentos na conta da Correct** (veja abaixo).

## Se houver diferença
Diferença = saldo do banco − saldo esperado. **Negativa = falta dinheiro no banco** (mais grave). Positiva = sobra no banco.
1. Abra o item no histórico e confira as parcelas (carteiras, parceiros, créditos a liberar, conta da Correct, saques em trânsito, pedidos em andamento, a receber dos empregadores).
2. Procure a causa mais comum, nesta ordem:
   - tarifa ou imposto do banco ainda não lançado;
   - Pix pago (saque) e esquecido sem marcar como pago, ou marcado como pago sem ter feito o Pix;
   - Pix recebido pelo banco que não gerou crédito no sistema (confira o extrato do banco);
   - entrada por fora do sistema não lançada;
   - valor digitado errado (refaça a conferência com o saldo certo; as duas ficam no histórico).
3. Corrigindo a causa (lançamento ou saque), **faça uma nova conferência**. Se fechar, não precisa explicar a anterior.
4. Se a causa não for achada no mesmo dia, clique em **Explicar diferença** e escreva o que você verificou (só dá para explicar uma vez; mínimo de 10 caracteres). **Avise a direção (sócios).** Diferença negativa sem causa conhecida não deve ficar parada.
5. Diferença que se repete todo dia com o mesmo valor quase sempre é um lançamento esquecido: não ignore.

## Como lançar tarifa, imposto ou entrada por fora
**Caixa > Lançamentos na conta da Correct**
1. Tipo: **Saída** (o banco cobrou/pagou) ou **Entrada** (dinheiro entrou fora do sistema).
2. Escolha o motivo, digite o valor, o dia em que aconteceu no banco e uma descrição clara.
3. Clique em **Lançar** e confirme. **Não dá para editar nem apagar.** Se errar, faça um lançamento contrário e descreva o motivo.
Atenção: recarga de usuário e pagamento de fatura de empregador **têm fluxo próprio**; não use este lançamento para eles.

## Fins de semana e feriados (a confirmar)
O Pix entra todo dia. Sugestão: conferir só em dia útil; a conferência da segunda-feira (ou do primeiro dia útil) cobre o período. Se houver saque pendente no fim de semana, confira o caixa antes de pagar.

## Regras de ouro
- Digite o saldo **real do banco**, nunca o do sistema.
- Não ajuste lançamento só para "fechar". Todo lançamento precisa de causa e descrição verdadeiras.
- Não compartilhe a senha do painel. Cada pessoa usa seu próprio acesso.
- Em caso de dúvida sobre uma diferença, pare e avise a direção (sócios).

## O que o sistema faz sozinho
- Guarda cada conferência (data, quem conferiu, saldo do banco, saldo esperado, diferença, parcelas). **Ninguém edita nem apaga.**
- Se houver diferença ou cobertura negativa, envia um aviso ao canal de alertas administrativos do Slack.
- A tela avisa quando a conferência de hoje ainda não foi feita (não há lembrete por Slack).

Detalhes técnicos: `mapa-fluxos-de-dinheiro.md`, seções 17 (conferência) e 18 (lançamentos).
