# Integração de Pix dinâmico com Mercado Pago

## Fluxo implementado

1. O cliente escolhe serviço, data e horário. Antes de gravar a solicitação, a tela confirma que o perfil tem CPF válido, evitando deixar uma reserva pendente sem possibilidade de gerar o Pix.
2. Ao tocar em **Gerar Pix e continuar**, o frontend envia o ID da solicitação e o Firebase ID token para `POST /api/payments/pix`.
3. A API Node valida o dono do agendamento, lê e valida o CPF e e-mail no perfil do cliente, consulta preço e sinal atuais do serviço no Firestore e solicita uma cobrança Pix ao Mercado Pago com chave de idempotência e vencimento em 30 minutos.
4. A API grava a cobrança em `/pagamentos` e devolve o código Pix copia e cola e o vencimento; a interface mostra o código para copiar, sem renderizar a imagem do QR Code.
5. O Mercado Pago notifica `POST /api/webhooks/mercadopago`. A API valida `x-signature`, consulta o pagamento diretamente no Mercado Pago e compara ID, valor e moeda antes de atualizar os documentos.
6. A reserva só fica `confirmado` quando o sinal foi aprovado e não existe liberação médica pendente. Com liberação pendente, o sinal é registrado, mas a decisão administrativa continua necessária.

O código copia e cola emitido é uma cobrança Pix dinâmica e individual para aquele agendamento. Não é a chave Pix aleatória permanente da clínica: o Mercado Pago gera o código da cobrança, e o valor é direcionado à conta vinculada ao Access Token configurado na API. Para creditar a conta Mercado Pago da clínica no CNPJ, use o Access Token dessa própria conta. O perfil do cliente armazena o CPF validado e a tela de agendamento não pede esse dado. Nesta entrega, o pagamento está limitado a Pix; cartão e boleto não são apresentados como opções ativas.

A geração Pix simulada das antigas Cloud Functions foi desativada: ela montava um payload manual sem validade de cobrança. O checkout do cliente deve usar exclusivamente a API `apps/payments-api`, que valida o CRC do código recebido do Mercado Pago antes de exibi-lo.

## Variáveis privadas da API

Configure no recurso Coolify que executa o Dockerfile na raiz do repositório:

| Variável                        | Uso                                                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `MERCADO_PAGO_ACCESS_TOKEN`     | Access Token de teste durante homologação; token de produção apenas quando for publicar cobranças reais. |
| `MERCADO_PAGO_WEBHOOK_SECRET`   | Segredo usado para validar a assinatura dos webhooks cadastrados no Mercado Pago.                        |
| `MERCADO_PAGO_WEBHOOK_URL`      | URL HTTPS pública completa da rota `/api/webhooks/mercadopago`.                                          |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | JSON da conta de serviço do Firebase Admin, em uma única variável. Nunca colocar no Git ou no frontend.  |
| `PAYMENTS_API_ALLOWED_ORIGINS`  | Origens exatas separadas por vírgula, por exemplo `https://clinica.kndevs.tech,http://localhost:5173`.   |
| `PORT`                          | Porta interna da API. Use `8081` no Coolify.                                                             |

O endpoint público de saúde é `GET /health`. O frontend recebe somente a URL pública da API em `VITE_PAYMENTS_API_URL`; essa variável não é segredo.

## Homologação

1. No Mercado Pago Developers, crie/seleciona uma aplicação de teste e use o Access Token de teste.
2. Cadastre a URL pública da API como URL de notificações para eventos de pagamento e copie o segredo de assinatura gerado pelo Mercado Pago para `MERCADO_PAGO_WEBHOOK_SECRET`.
3. Cadastre o serviço `apps/payments-api` como recurso separado no Coolify, usando o repositório e branch de desenvolvimento. Selecione **Dockerfile**, contexto na raiz `/` e arquivo `Dockerfile`.
4. Configure a porta interna `8081` e o domínio HTTPS `apipagamento.kndevs.tech` no Coolify.
5. Crie no DNS da Hostinger o registro A `api` apontando ao IP público do mesmo VPS, se esse subdomínio ainda não existir.
6. Configure as variáveis privadas acima no Coolify, incluindo `MERCADO_PAGO_WEBHOOK_URL=https://apipagamento.kndevs.tech/api/webhooks/mercadopago`, e faça o primeiro deploy manual. Verifique `https://apipagamento.kndevs.tech/health`.
7. No recurso do frontend, defina `VITE_PAYMENTS_API_URL=https://apipagamento.kndevs.tech` como variável disponível no build e redeploye o frontend.
8. Faça uma cobrança pequena com conta/credenciais de teste e confirme: código copia e cola exibido, documento criado em `/pagamentos`, webhook recebido e status atualizado após a consulta do provedor.

Não publique credenciais de produção até concluir o teste ponta a ponta. O deploy não é executado automaticamente por esta alteração.

## Desenvolvimento local

Instale os workspaces com `npm ci`. A API aceita emuladores locais de Firestore e Auth quando ambos
`FIRESTORE_EMULATOR_HOST` e `FIREBASE_AUTH_EMULATOR_HOST` estiverem definidos; neste modo não exige
conta de serviço. Para criar uma cobrança real ainda são necessários tokens de teste do Mercado Pago,
e o webhook requer uma URL pública HTTPS que encaminhe à máquina local. Para desenvolvimento sem
cobrança real, rode os testes unitários do workspace `@clinica/payments-api`.

```bash
npm run test -w @clinica/payments-api
npm run build:payments-api
```

O projeto não usa Cloud Functions para esta integração de pagamento. A API auto-hospedada usa Firebase
Admin no VPS, então as Security Rules não são aplicadas a essas escritas privilegiadas; por isso cada
rota verifica autenticação, vínculo, preço e estado antes de alterar documentos.
