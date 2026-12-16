# Credenciamento de parceiros x API

[Índice](../README.md)

Testado em 16/12/2026, `partner-first-register-form` e `api-correct` na branch `main`, com banco local. E-mail, Sicredi, Slack e automações foram desativados durante o teste.

## Correções (branch `dev`, ainda não publicada)

| Item | Situação |
| --- | --- |
| S1, S2, S3 | Corrigidos: contrato, assinatura, valor e Pix exigem o token de cadastro ou o login da própria empresa; quem volta recebe um link por e-mail |
| S4 | Corrigido: limite por IP no cadastro, na consulta e no pedido de link |
| 1 a 9, 11, 12 | Corrigidos |
| 10 (código de indicação) | Aberto: não existe cadastro de códigos para conferir |
| Valor da adesão e taxa "Vitrine" | Passam a ser exibidos |

Antes de publicar, criar `SECRET_KEY_TOKEN_BUSINESS_REGISTRATION` e `REGISTRATION_FRONTEND_URL` na API. **API e formulário precisam ser publicados juntos.**

Continuam abertos: registro do IP na assinatura, link dos termos de uso e CNPJ alfanumérico (a API aceita, mas a máscara do formulário só aceita números).

Os resultados abaixo são do teste feito antes das correções.

## O que funcionou

Validação de CNPJ na tela, preenchimento pelo CEP, cadastro de pessoa jurídica e física, dados mantidos ao usar Voltar, código de indicação vindo do link (status `pending_contract`), geração e assinatura do contrato (status `awaiting_payment`), bloqueio de documento e e-mail repetidos, e escape de HTML no contrato.

## Segurança

| # | Gravidade | Problema | Recomendação |
| --- | --- | --- | --- |
| S1 | Alta | Com apenas o CNPJ, qualquer pessoa obtém o ID do cadastro e lê o contrato, com CPF do responsável e endereço | Exigir um código enviado ao e-mail cadastrado ou um link com token que expira |
| S2 | Alta | Qualquer pessoa com esse ID assina o contrato pelo parceiro, sem login | Mesma proteção, e registrar IP, data e versão do contrato |
| S3 | Média | A geração de Pix de adesão também é aberta e pode criar cobranças em série | Proteger e reaproveitar a cobrança ainda válida |
| S4 | Média | 30 consultas de CNPJ seguidas não foram limitadas | Limite de requisições por IP |

## Erros

| # | Gravidade | Problema | Onde |
| --- | --- | --- | --- |
| 1 | Alta | Se o ramo oferece programas e nenhum é marcado, "Enviar Cadastro" não faz nada e não mostra mensagem (visto com 1 e com 2 programas; 97 dos 105 ramos têm programas) | Etapa 3; com um programa, o campo desmarcado vira `false`, rejeitado por `partnerSchema.ts` |
| 2 | Alta | CPF `111.111.111-11` do responsável é aceito e vai para o contrato | `step2SchemaPJ` só confere 11 dígitos; a API também não valida |
| 3 | Alta | A API aceita CNPJ inválido e e-mail sem formato de e-mail | `POST /business/register` |
| 4 | Média | Falha no Pix mostra "Request failed with status code 500" no topo, fora da área visível | `SuccessScreen.tsx` |
| 5 | Média | "Vimos que o estabelecimento ___ já iniciou o cadastro": o nome sai em branco | `GET /business/check` não devolve `corporate_reason` |
| 6 | Baixa | Antes de escolher o ramo principal aparece "Invalid input: expected string, received undefined" | Etapa 3 |
| 7 | Baixa | Requisição sem `partnerConfig` devolve 500 com mensagem interna | API |
| 8 | Alta | A etapa 2 aceita nome "a", telefone zerado, número "abc", estado "ZZ" e CEP inexistente | `step2SchemaPF` e `step2SchemaPJ` |
| 9 | Média | CEP inexistente não gera aviso | Etapa 2 |
| 10 | Média | Código de indicação inexistente é aceito e gravado | API |
| 11 | Baixa | Nome vazio mostra "Too small: expected string to have >=1 characters" | Etapa 2, pessoa física |
| 12 | Baixa | "Codigo de indicacao aplicado automaticamente" sem acentos | Etapa 1 |

## Melhorias

- Mostrar o valor da taxa de adesão antes de gerar o Pix.
- Buscar a taxa "Vitrine do App" do ramo; hoje está fixa em 0,95% no código.
- Criar link para os termos de uso; só a política de privacidade tem.
- O preenchimento por CNPJ traz dados incompletos em alguns casos: avisar para conferir.

## Não testado

Pagamento e confirmação do Pix (a pedido), aprovação pelo admin e uso em celular (não foi possível reduzir a área visível do navegador).
