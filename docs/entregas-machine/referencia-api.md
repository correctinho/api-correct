# Machine (TaxiMachine) - referência das rotas usadas pela entrega

Gerado a partir da coleção pública do Postman (`colecao-postman.json`, mesma pasta). Fonte: https://documenter.getpostman.com/view/30402848/2s9YkgDkKa


## Obter empresas
`GET https://api.taximachine.com.br/api/integracao/empresa`

Retorna todas as empresas conveniadas à central, podendo também retornar os dados de uma empresa específica, ou a do usuário, caso seja um usuário da empresa.

O campo "dados_extras" somente é retornado com autenticação de Central. Caso uma quebra de linha ocorra, serão retornados os caracteres "\r\n" indicando a quebra de linha.

Para ter acesso ao endpoint o usuário autenticado deve ter a permissão “API - Empresa”.

**Resposta de exemplo (200 - Obter empresas, 200):**
```json
{
    "success": true,
    "response": [
        {
            "id": "873",
            "nome": "Cole Group",
            "numero_contrato": "419",
            "endereco": "Rua 32",
            "complemento": null,
            "bairro": "Centro",
            "cidade": "Barretos",
            "uf": "SP",
            "cep": "14783-215",
            "lat": "-20.556480000",
            "lng": "-48.577464800",
            "telefone": "290-991-4725",
            "status_empresa": "A",
            "data_hora_cadastro": "2024-07-21 12:15:00",
            "dados_extras": "Dados extras 1\r\nDados extras 2",
            "tipo_documento": "CPF",
            "documento": "xxx.xxx.xxx-xx",
            "tipos_pagamento": [
                "B",
                "C"
            ],
            "categorias": [
                {
                "id": "72",
                "nome": "Categoria1"
                },
                {
                "id": "94",
                "nome": "Categoria2"
                }
            ]
        },
        {
            "id": "895",
            "nome": "Empresa Deletada",
            "numero_contrato": null,
            "endereco": null,
            "complemento": null,
            "bairro": null,
            "cidade": null,
            "uf": null,
            "cep": null,
            "lat": null,
            "lng": null,
            "telefone": null,
            "status_empresa": "D",
            "data_hora_cadastro": "2023-08-10 14:20:00",
            "dados_extras": null,
            "tipo_documento": null,
            "documento": null,
            "tipos_pagamento": [],
            "categorias": []
        },
        {
            "id": "{{randomInt}}",
            "nome": "Grant and Sons",
            "numero_contrato": "{{randomInt}}",
           
```

**Resposta de exemplo (200 - Obter empresa autenticação Central, 200):**
```json
{
    "success": true,
    "response": {
        "id": "876",
        "nome": "Douglas, Wintheiser and Hoeger",
        "numero_contrato": "991",
        "endereco": "Rua Evandro Câmara, 717",
        "complemento": "Casa",
        "bairro": "Santo Antonio",
        "cidade": "Montes Claros",
        "uf": "MG",
        "cep": "39402-512",
        "lat": "-16.717750600",
        "lng": "-43.834090700",
        "telefone": "869-821-8953",
        "status_empresa": "A",
        "data_hora_cadastro": "2023-12-27 10:30:45",
        "dados_extras": "Dados extras 1\r\nDados extras 2",
        "tipo_documento": "CPF",
        "documento": "xxx.xxx.xxx-xx",
        "tipos_pagamento": [
            "B",
            "C"
        ],
        "categorias": [
            {
            "id": "72",
            "nome": "Categoria1"
            },
            {
            "id": "94",
            "nome": "Categoria2"
            }
        ],
        "admins": [
            {
                "nome": "Maritza22",
                "email": "Jayden_Brekke@example.org"
            }
        ]
    }
}
```

## Obter posição do entregador
`GET https://api.taximachine.com.br/api/integracao/posicaoCondutor`

O retorno será a latitude e longitude do condutor no instante. Caso a entrega ainda estiver na fase de despacho (status distribuindo, pendente ou aguardando aceite) ou já estiver sido finalizada/cancelada (status não atendida, cancelada ou finalizada), o retorno será laitude e longitude null.

**Resposta de exemplo (200 - Obter posição do entregador, 200):**
```json
{
    "success": true,
    "response": {
        "lat_condutor": "33.1924",
        "lng_condutor": "18.2128"
    }
}
```

**Resposta de exemplo (400 - Entrega não encontrada, 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 25,
            "message": "Solicitacao não encontrada."
        }
    ]
}
```

## Estimar solicitação
`GET https://api.taximachine.com.br/api/integracao/estimarSolicitacao`

Permite obter a estimativa do valor da solicitação em uma única categoria.

Para ter acesso ao endpoint o usuário autenticado deve ter a permissão de “API - Entrega”.

**Resposta de exemplo (200 - Estimar solicitação por localização, 200):**
```json
{
    "success": true,
    "response": {
        "estimativa_valor": 599.47,
        "estimativa_minutos": 7,
        "estimativa_km": 4.05,
        "categoria_nome": "repellat",
        "tarifa_nome": "iste",
        "partida": {
            "lat": -16.7177506,
            "lng": -43.8340907
        },
        "desejado": {
            "lat": -16.7049531,
            "lng": -43.8199862
        }
    }
}
```

**Resposta de exemplo (200 - Estimar solicitação por latitude e longitude, 200):**
```json
{
    "success": true,
    "response": {
        "estimativa_valor": 909.93,
        "estimativa_minutos": 8,
        "estimativa_km": 4.05,
        "categoria_nome": "nihil",
        "tarifa_nome": "dignissimos",
        "partida": {
            "lat": "-16.7176723",
            "lng": "-43.8341584"
        },
        "desejado": {
            "lat": "-16.7049531",
            "lng": "-43.8199862"
        }
    }
}
```

## Abrir solicitação
`POST https://api.taximachine.com.br/api/integracao/abrirSolicitacao`

Por meio desse endpoint, é permitido abrir novas solicitações. Caso seja informado a data e a hora em que a solicitação deve ser aberta, é criada uma solicitação programada.

As formas de pagamento possíveis são:

Dinheiro (D)

Débito (máquina) (B)

Crédito máquina (C)

Pix (X)

Picpay (P)

Whatsapp (H)

Faturado (F)

Carteira de créditos (R)

Código de confirmação

É possível especificar um código de confirmação para a parada, dado as seguintes regras:

O código não pode ser menor que 1

O código não pode ser maior que 9999

O código pode ser repetido para as paradas

O código de confirmação só pode ser especificado se a configuração Solicitar código de confirmação de entregas dos pedidos esteja ativa. 

Para ter acesso ao endpoint é necessário que o usuário tenha a permissão "API - Entrega".

**Corpo (exemplo):**
```json
{
    "forma_pagamento": "D",
    "empresa_id": {{empresa_id}},
    "condutor": {
        "tipo_identificacao": "I",
        "identificacao": {{entregador_id}}
    },
    "categoria_id": 312,
    "categoria_nome": "quis",
    "partida": {
        "endereco": "Rua Evandro Câmara, 717",
        "bairro": "Monte Carmelo",
        "complemento": "ut officiis magni",
        "cidade": "Montes Claros",
        "estado": "MG",
        "referencia": "Dolorem porro qui aut cum.",
        "lat": "-16.7176723",
        "lng": "-43.8341584"
    },
    "paradas": [
        {
            "endereco_parada": "Aeroporto de Montes Claros - Mário Ribeiro",
            "bairro_parada": "Jaraguá",
            "complemento_parada": "consequatur magnam autem",
            "cidade_parada": "Montes Claros",
            "estado_parada": "MG",
            "referencia_parada": "Velit corporis rerum reiciendis et aperiam.",
            "lat_parada": "-16.7176723",
            "lng_parada": "-43.8341584",
            "id_externo": "503",
            "observacao_parada": "Vel et distinctio consequatur explicabo dolorem.",
            "nome_cliente_parada": "Nadine Anderson",
            "telefone_cliente_parada": "(099) 99999-9999",
            "codigo_confirmacao": "9999",
            "valor_cobrar": 228.73
        }
    ],
    "retorno": true,
    "data": "01/01/2001",
    "hora": "00:00:00",
    "antecedencia": 0
}
```

**Resposta de exemplo (200 - Abrir solicitação por empresa_id, 200):**
```json
{
    "success": true,
    "response": {
        "id_mch": "383"
    }
}
```

**Resposta de exemplo (200 - Abrir solicitação por localização, 200):**
```json
{
    "success": true,
    "response": {
        "id_mch": "161"
    }
}
```

## Obter solicitações
`GET https://api.taximachine.com.br/api/integracao/solicitacao`

Ao acionar, são retornadas todas as solicitações da central conforme os parâmetros informados. O intervalo máximo é de 30 dias. Ao ser enviado o identificador da solicitação, será retornado apenas os dados da solicitação em si, desconsiderando os outros parâmetros.

Contém paginação 

Para ter acesso ao endpoint o usuário autenticado deve ter a permissão de “API - Entrega”. 

Obter entregas

Esta solicitação é usada para obter uma lista de entregas.

Exemplo de Solicitação

GET https://api.taximachine.com.br/api/integracao/solicitacao?id=483&status_solicitacao=F&tipo_pagamento=D&cliente_id={{cliente_id}}&taxista_id={{entregador_id}}&empresa_id={{empresa_id}}&data_hora_solicitacao_min=2023-01-01T23:59:59.999Z&data_hora_solicitacao_max=2023-12-18T23:59:59.999Z&pagina=1&limite=1

Exemplo de Resposta

{
    "success": true,
    "response": [
        {
            "id": "3000",
            "data_hora_solicitacao": "2015-05-01 06:35:07",
            "status_solicitacao": "N",
            "cliente_id": "503",
            "nome_passageiro": "Nome Passageiro",
            "empresa_id": 5984,
            "bandeira_chamada_id": "8",
            "data_hora_aceite": "",
            "data_hora_finalizacao": "",
            "data_hora_cancelamento": "",
            "data_hora_pendencia": "2015-05-01 06:38:34",
            "distancia_coleta_km": "",
            "valor_corrida": "0",
            "condutor_especificado": "1",
            "com_retorno": true,
            "taxista_id": "",
            "nome_taxista": "",
            "telefone_taxista": "",
            "veiculo": "",
            "placa_veiculo": "",
            "cor_veiculo": "Azul",
            "duracao_corrida": "0",
            "distancia_percorrida_km": "0",
            "taxas_cancelamento": null,
            "paradas": []
        },
        {
            "id": "3001",
            "data_hora_solicitacao": "2015-05-01 06:37:23",
            "status_solicitacao": "N",
            "cliente_id": "503",
            "nome_passageiro": "Nome Passageiro 2",
            "empresa_id": 4898,
            "bandeira_chamada_id": "8",
            "data_hora_aceite": "",
            "data_hora_finalizacao": "",
            "data_hora_cancelamento": "",
            "data_hora_pendencia": "2015-05-01 06:39:03",
            "distancia_coleta_km": "",
            "valor_corrida": "0",
            "condutor_especificado": "1",
            "com_retorno": true,
            "taxista_id": "",
            "nome_taxista": "",
            "telefone_taxista": "",
            "veiculo": "",
            "placa_veiculo": "",
            "cor_veiculo": null,
            "duracao_corrida": "0",
            "distancia_percorrida_km": "0",
            "taxas_cancelamento": null,
            "paradas": []
        },
        ...
    ]
}

**Resposta de exemplo (200 - Obter solicitação por O.S, 200):**
```json
{
    "success": true,
    "response": [
        {
            "id": "561",
            "data_hora_solicitacao": "2023-12-15 16:25:57",
            "status_solicitacao": "F",
            "cliente_id": "521",
            "nome_passageiro": "Schuster, Leuschke and Carter",
            "empresa_id": 872,
            "bandeira_chamada_id": "963",
            "condutor_id": "804",
            "nome_condutor": "Irvin Hodkiewicz",
            "telefone_condutor": "(099) 99999-9999",
            "veiculo": "ducimus",
            "placa_veiculo": "AAA-9999",
            "cor_veiculo": null,
            "valor_corrida": "374.93",
            "codigo_coleta": "272",
            "duracao_corrida": "8",
            "distancia_percorrida_km": "4.05",
            "taxas_cancelamento": null,
            "coleta": {
                "endereco": "Rua K",
                "complemento": null,
                "referencia": null,
                "bairro": "Jaguar",
                "cidade": "Montes Claros",
                "estado": "MG",
                "lat": "-16.704921150",
                "lng": "-43.819967239"
            },
            "paradas": [
                {
                    "id": "207",
                    "endereco": "Aeroporto de Montes Claros - Mário Ribeiro",
                    "complemento": "",
                    "bairro": "Jaraguá",
                    "cidade": "Montes Claros",
                    "uf": "MG",
                    "lat": "-16.704953100",
                    "lng": "-43.819986200",
                    "ordem": 0,
                    "numero_pedido": "584",
                    "link_rastreio_pedido": "https://link-rastreio-exemplo/pedido/rastreio/ab15b167"
                }
            ]
        }
    ]
}
```

**Resposta de exemplo (200 - Obter solicitações por cliente, 200):**
```json
{
    "success": true,
    "response": [
        {
            "id": "50",
            "data_hora_solicitacao": "2023-12-15 16:25:57",
            "status_solicitacao": "F",
            "cliente_id": "{{cliente_id}}",
            "nome_passageiro": "Kuhn Inc",
            "empresa_id": 411,
            "bandeira_chamada_id": "768",
            "condutor_id": "119",
            "nome_condutor": "Marlene Kemmer",
            "telefone_condutor": "(099) 99999-9999",
            "veiculo": "odio",
            "placa_veiculo": "AAA-9999",
            "cor_veiculo": null,
            "valor_corrida": "199.48",
            "codigo_coleta": 482,
            "duracao_corrida": "8",
            "distancia_percorrida_km": "4.05",
            "taxas_cancelamento": null,
            "coleta": {
                "endereco": "Rua K",
                "complemento": null,
                "referencia": null,
                "bairro": "Jaguar",
                "cidade": "Montes Claros",
                "estado": "MG",
                "lat": "-16.704921150",
                "lng": "-43.819967239"
            },
            "paradas": [
                {
                    "id": "529",
                    "endereco": "Aeroporto de Montes Claros - Mário Ribeiro",
                    "complemento": "",
                    "bairro": "Jaraguá",
                    "cidade": "Montes Claros",
                    "uf": "MG",
                    "lat": "-16.704953100",
                    "lng": "-43.819986200",
                    "ordem": 0,
                    "numero_pedido": "593",
                    "link_rastreio_pedido": "https://link-rastreio-exemplo/pedido/rastreio/fd15b167"
                }
            ]
        }
    ]
}
```

## Obter status da solicitação
`GET https://api.taximachine.com.br/api/integracao/solicitacaoStatus`

A solicitação, obrigatoriamente, deve pertencer à bandeira. Os possíveis retornos de status são:

D - Distribuindo

G - Aguardando aceite

A - Aceita

S - Em Espera

E - Em andamento

F - Finalizada

N - Não atendida

C - Cancelada

P - Pendente.

Para ter acesso ao endpoint o usuário autenticado deve ter a permissão de “Entrega”

**Resposta de exemplo (200 - Obter status da solicitação, 200):**
```json
{
    "success": true,
    "response": {
        "status": "A"
    }
}
```

**Resposta de exemplo (400 - Atributo id_mch obrigatório, 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 24,
            "message": "Formato da entrada incorreto."
        }
    ]
}
```

## Cancelar solicitação
`POST https://api.taximachine.com.br/api/integracao/cancelar`

Cancela a solicitação, modificando o seu status para C. A solicitação não pode ter sido finalizada, cancelada ou não atendida anteriormente.

Para ter acesso ao endpoint o usuário autenticado deve ter a permissão de “API - Entrega”.

**Corpo (exemplo):**
```json
{
    "id_mch": "<int<",
    "motivo_id": "<int>"
}
```

**Resposta de exemplo (200 - Cancelar solicitação, 200):**
```json
{
    "success": true,
    "response": {
        "status": "success",
        "mensagem": "Entrega cancelada com sucesso"
    }
}
```

**Resposta de exemplo (400 - Não encontrado, 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 25,
            "message": "Solicitacao não encontrada."
        },
        {
            "code": 26,
            "message": "Motivo do cancelamento não encontrado."
        }
    ]
}
```

## Obter recibo da solicitação
`GET https://api.taximachine.com.br/api/integracao/reciboEntrega`

Retorna as informações necessárias para a construção do recibo da solicitação. A solicitação deve pertencer a bandeira e ter seu status como finalizada (F).

**Resposta de exemplo (200 - Obter recibo, 200):**
```json
{
    "success": true,
    "response": {
        "id_mch": "5642",
        "condutor": {
            "nome": "Ms. Esther Koelpin",
            "telefone": "(099) 99999-9999",
            "modelo": "temporibus",
            "placa": "AAA-9999"
        },
        "dados_solicitacao": {
            "valor": "663.39",
            "duracao": "8",
            "distancia": "4.05",
            "tarifa": "fugiat",
            "id_categoria": "37",
            "categoria": "et",
            "descricao_categoria": "voluptas",
            "desconto": 216.75,
            "tipo_pagamento": "D"
        },
        "empresa": {
            "empresa_id": "763",
            "nome": "Bayer - Quitzon",
            "cpf": "999.999.999-99"
        },
        "partida": {
            "endereco": "Rua Evandro Câmara, 717",
            "bairro": "Centro",
            "cidade": "Montes Claros",
            "estado": "Minas Gerais",
            "data_hora": "2023-01-02T10:28:28Z"
        },
        "desejado": {
            "endereco": null,
            "bairro": null,
            "cidade": null,
            "estado": null,
            "data_hora": "2023-01-02T10:35:22Z"
        }
    }
}
```

**Resposta de exemplo (400 - Solicitação não finalizada, 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 27,
            "message": "Solicitação não finalizada."
        }
    ]
}
```

## Obter link de rastreio dos pedidos
`GET https://api.taximachine.com.br/api/integracao/obterLinkRastreio/:id`

Permite obter o link de rastreio para todos os pedidos de uma solicitação.
Também gera o código de confirmação do pedido quando a configuração da central "Solicitar código de confirmação de entrega dos pedidos" estiver ativa.

**Resposta de exemplo (200 - Links criados, 200):**
```json
{
    "success": true,
    "response": [
        {
            "parada_id": "46868",
            "link_rastreio": "https://link-rastreio/pedido/rastreio/fd15b167",
            "codigo_confirmacao": 3622
        },
        {
            "parada_id": "46869",
            "link_rastreio": "https://link-rastreio/pedido/rastreio/2372c587",
            "codigo_confirmacao": 2335
        },
        {
            "parada_id": "46870",
            "link_rastreio": "https://link-rastreio/pedido/rastreio/577e0a2f",
            "codigo_confirmacao": 1056
        }
    ]
}
```

**Resposta de exemplo (400 - Solicitação cancelada, não atendida ou finalizada., 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 25,
            "message": "Solicitacao não encontrada."
        }
    ]
}
```

## Obter Detalhes Solicitação
`GET https://api.taximachine.com.br/integracao/v1/request/:id`



**Resposta de exemplo (200 - Obter Detalhes Solicitação, 200):**
```json
{
    "request_id": "int",
    "external_id": "string",
    "full_code": "ENUM",
    "short_code": "string(2)",
    "requested_at": "ISO8601",
    "manager": "string",
    "route_key": "string",
    "return_trip": "bool",
    "category": "string",
    "driver": {
        "id": "int",
        "name": "string",
        "phone": "string",
        "cpf": "string",
        "vtr": "string",
        "vehicle_plate": "string",
        "vehicle_model": "string"
    },
    "enterprise": {
        "id": "int",
        "name": "string"        
    },
    "progress": {
        "accepted_at": "ISO8601",
        "accept_lat": "float",
        "accept_lng": "float",
        "accept_eta_seconds": "int",
        "accept_eta_km": "float",
        "accept_duration_minutes": "int",
        "accept_distance_km": "float",
        "estimated_distance_km": "float",
        "estimated_duration_minutes": "int",
        "estimated_value": "decimal",
        "pickup_arrival": "ISO8601",
        "arrival_at_surroundings": "ISO8601",
        "start_trip": "ISO8601",
        "pending_at": "ISO8601"
    },
    "finished": {
        "finished_at": "ISO8601",
        "finalized_distance_km": "float",
        "traveled_distance_km": "float",
        "stopped_time_virtual_taximeter": "int",
        "final_value": "float",
        "coupon_value": "float",
        "address": {
            "address": "string",
            "neighborhood": "string",
            "city": "string",
            "state": "string",
            "latitude": "float",
            "longitude": "float"
        }
    },
    "cancellation": [
        {
            "cancelled_at": "ISO8601",
            "cancelled_reason": "string",
            "cancelled_by": "string",
            "cancelled_by_name": "string"
        }
    ],
    "stops": [
```

**Resposta de exemplo (400 - Não enviar o identificador da solicitação, 400):**
```json
{
    "error": "ID parameter is required for GET requests"
}
```

## Cadastrar webhook
`POST https://api.taximachine.com.br/api/integracao/cadastrarWebhook`

Permite cadastrar novas URLs para o webhook.

**Corpo (exemplo):**
```json
{
  "tipo": "<string>",
  /**
    (Required). Indica o tipo de webhook 
    Valores aceitos: posicao ou status
  */
  "url": "<string>",
  /**
    (Required). Indica a URL que receberá o evento 
  */
  "responsabilidade": "<string>"
  /**
    (Required) se o usuário autenticado não for de "empresa". Define quem é o responsável pelo evento.

    Valores aceitos:

    - solicitante: A responsabilidade é de quem abriu a solicitação
    - corrida: A responsabilidade é de quem aceitou a corrida

    IMPORTANTE: para usuários "empresa", a responsabilidade será definida automaticamente, sobrescrevendo qualquer informação enviada nesse campo.
  */
}
```

**Resposta de exemplo (200 - Cadastrar webhook, 200):**
```json
{
    "success": true,
    "response": {
        "mensagem": "Webhook criado com sucesso"
    }
}
```

**Resposta de exemplo (400 - Atributos obrigatórios, 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 2,
            "message": "Atributo 'tipo' é obrigatório."
        },
        {
            "code": 2,
            "message": "Atributo 'url' é obrigatório."
        },
        {
            "code": 2,
            "message": "Atributo 'responsabilidade' é obrigatório."
        }
    ]
}
```

## Atualizar webhook
`PUT https://api.taximachine.com.br/api/integracao/atualizarWebhook/:id`

Permite atualizar a URL de um webhook.

O id do webhook deve ser passado como parâmetro no endpoint.

É possível uma central atualizar o webhook de uma empresa cadastrada em sua operação.

**Corpo (exemplo):**
```json
{
   "url":"https://webhook.site/hash-da-nova-url-830f-f1610d8b0061"
}
```

**Resposta de exemplo (200 - Atualizar webhook, 200):**
```json
{
    "success": true,
    "response": {
        "mensagem": "Webhook atualizado com sucesso"
    }
}
```

**Resposta de exemplo (400 - Atributos obrigatórios ausentes, 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 2,
            "message": "Atributo 'url' é obrigatório."
        }
    ]
}
```

## Listar webhook
`GET https://api.taximachine.com.br/api/integracao/listarWebhook`

Permite visualizar os webhooks cadastrados.

O campo id retornado pode ser utilizado para as operações de deleção e atualização.
Caso alguma empresa da central tenha cadastrado um webhook, a central poderá visualizar esta informação por meio do retorno em que o campo empresa_id é informado, bem como o campo "responsável" será empresa.

Caso a requisição esteja sendo realizada por uma empresa, apenas os webhooks que a pertencem serão retornados.

**Resposta de exemplo (200 - Listar webhook, 200):**
```json
{
    "success": true,
    "response": {
        "webhooks": [
            {
                "id": "2",
                "empresa_id": "115",
                "tipo": "status",
                "responsavel": "empresa",
                "url": "https://url-webhook-empresa.com"
            },
            {
                "id": "3",
                "tipo": "posicao",
                "responsavel": "solicitante",
                "url": "https://url-de-teste1.com"
            },
            {
                "id": "4",
                "tipo": "posicao",
                "responsavel": "corrida",
                "url": "https://url-de-teste.com"
            }
        ],
        "quantidade_webhooks": 3
    }
}
```

## Deletar webhook
`DELETE https://api.taximachine.com.br/api/integracao/deletarWebhook/:id`

Permite deletar um webhook.
Basta informar o id no endpoint chamado.
É possível uma central deletar o webhook de uma empresa cadastrada em sua operação.

**Resposta de exemplo (200 - Deletar webhook, 200):**
```json
{
    "success": true,
    "response": {
        "mensagem": "Webhook deletado com sucesso"
    }
}
```

**Resposta de exemplo (400 - Deletar webhook, 400):**
```json
{
    "success": false,
    "errors": [
        {
            "code": 119,
            "message": "ID do webhook inválido"
        }
    ]
}
```