# Material do Drive: avaliação

[Índice](README.md)

Avaliado em 16/12/2026. O código foi tratado como referência. Não foram abertos o documento `.env` nem a planilha `cadastro-em-massa-colaboradores.csv`.

## Útil e incorporado

| Documento | Observação |
| --- | --- |
| Lógica de Negócio de Benefícios, Programas e Produtos | Atual |
| Credenciamento do Comércio (A Distância e Local) | O endereço do portal parece antigo |
| Recarga pré-pago | Falta a aprovação automática por Pix |
| Grupos de benefícios | A rota de sincronização no código é `/benefit-groups/sync-members` |
| Lidando com pós-pago e Virada de Ciclo | O documento trata a renovação como pendente; o job já existe |
| Homologação e Produção | Base da seção de implantação |
| Banco de dados (Seed) | Base da carga inicial |
| Parceiros: tipos de usuários | Permissões principais conferem com as rotas |
| Visão Geral do Modelo de Pagamentos; Ciclos Pós Pago; Pré e Pós Pago; Transação B2B | Bom para regra de negócio. Corrigir: o exemplo de repasse em 25/03 deve ser 25/04, e o crédito transferido no B2B ganha data nova |
| Produtos 13 07 2026 | Catálogo comercial |
| Suporte Empregador e Suporte Parceiros | Manuais de uso das telas; não são documentação da API |

## Útil só como referência

| Documento | Motivo |
| --- | --- |
| Carrinho (5 documentos) | Bons contratos de requisição e resposta. Faltam frete e checkout |
| Fluxo de Agendamento de Serviços | Descreve a experiência do usuário, sem a API |
| Cadastro de um empregador; Admin do Empregador; Colaboradores em massa | Passo a passo antigo, com detalhes mudados (contrato, status, upload) |
| 0. Empregador + Empregado | Sequência ainda útil; o envio de documentos agora é por arquivo (multipart), não base64 |
| Documentação Vale Usuários | Campos de `GET /user-item/all`; conferir antes de usar |

## Desatualizado: arquivar

| Documento | Motivo |
| --- | --- |
| Regras de negócio | Modelagem proposta antes da implementação, com tabelas que não existem |
| Documentação novo usuário aplicativo e Documentação Ecommerce | Conteúdo praticamente igual, endereço antigo e base64. O segundo não trata de e-commerce |
| Busca por parceiros | Endereço antigo e exemplos em imagem |
| Chatbot Empregador | Substituído pelo Suporte Empregador. Diz que o empregador vê onde o colaborador compra, o oposto da regra atual de privacidade |
| Lógica de Ciclos Pós-Pagos e Repasses | Vazio |
| Documento sem título | Uma frase, já coberta |
| Passo a passo para alterar dados dos planos | Só indica o acesso ao banco; não convém manter em pasta compartilhada |

## Regras confirmadas em 16/12/2026

- O parceiro recebe o pós-pago um mês depois do mês seguinte ao fechamento do ciclo. O código segue a regra no ponto de venda.
- No B2B, o novo crédito ganha data nova. O código segue a regra.

Precisam de correção nos documentos do Drive: "Visão Geral do Modelo de Pagamentos" (exemplo de 25/03 e a frase sobre herdar a data), "Ciclos Pós Pago" (idem) e "Transação B2B" (os exemplos citam 25 de abril para compra em março; o correto é 25 de maio).

## Pendências

1. **Quem libera o crédito na data?** Os documentos descrevem liberação automática, que não existe nesta API.
2. **O empregador pode ver o histórico de compras?** A regra atual diz que não; vale conferir as telas e respostas.
