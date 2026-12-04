# Integração de Pix dinâmico com Mercado Pago

## Fluxo implementado

1. O cliente escolhe serviço, data e horário. Antes de gravar a solicitação, a tela confirma que o perfil tem CPF válido, evitando deixar uma reserva pendente sem possibilidade de gerar o Pix.
2. O backend da clínica cria a reserva de agendamento pendente com prazo fixo de 30 minutos para pagamento Pix. Essa duração é aplicada no servidor e não pode ser ampliada pelo navegador.
3. Ao tocar em **Gerar Pix e continuar**, o frontend envia o ID da reserva e o Firebase ID token para `POST /api/payments/pix`.
4. A API Node valida o dono do agendamento, lê e valida o CPF e e-mail no perfil do cliente, consulta preço e sinal atuais do serviço no Firestore e solicita uma cobrança Pix ao Mercado Pago com chave de idempotência e vencimento alinhado aos 30 minutos da reserva.
5. A API grava a cobrança seguindo o schema compartilhado em `/pagamentos` e devolve o código Pix copia e cola e o vencimento; a interface mostra o código para copiar, sem renderizar a imagem do QR Code.
6. O Mercado Pago notifica `POST /api/webhooks/mercadopago`. A API valida `x-signature`, consulta o pagamento diretamente no Mercado Pago e compara ID, valor e moeda antes de atualizar os documentos.
7. A reserva só fica `confirmado` quando o sinal foi aprovado e não existe liberação médica pendente. Com liberação pendente, o sinal é registrado, mas a decisão administrativa continua necessária.
8. Quando o agendamento transita de `pendente` para `confirmado` após a aprovação do Pix, a API dispara automaticamente (se `WHATSAPP_WEBHOOK_URL` estiver configurada) uma notificação de confirmação para o WhatsApp do cliente (respeitando `preferenciasContato.whatsapp` no perfil) e para o WhatsApp da administradora (`configuracoes/geral.whatsapp`).

O código copia e cola emitido é uma cobrança Pix dinâmica e individual para aquele agendamento. Não é a chave Pix aleatória permanente da clínica: o Mercado Pago gera o código da cobrança, e o valor é direcionado à conta vinculada ao Access Token configurado na API. Para creditar a conta Mercado Pago da clínica no CNPJ, use o Access Token dessa própria conta. O perfil do cliente armazena o CPF validado e a tela de agendamento não pede esse dado. Nesta entrega, o pagamento está limitado a Pix; cartão e boleto não são apresentados como opções ativas.

A geração Pix simulada das antigas Cloud Functions foi desativada para evitar exibir códigos copia e cola inválidos. O checkout deve usar a API `apps/payments-api`, que confere o CRC do código antes de devolvê-lo ao frontend.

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
| `WHATSAPP_WEBHOOK_URL`          | (Opcional) URL HTTPS do webhook genérico (n8n, Make ou gateway) para envio automático de WhatsApp.       |
| `WHATSAPP_WEBHOOK_SECRET`       | (Opcional) Segredo enviado no cabeçalho `X-Webhook-Secret` ao acionar `WHATSAPP_WEBHOOK_URL`.            |

Cole em `FIREBASE_SERVICE_ACCOUNT_JSON` o JSON válido original da conta de serviço. Preserve os `\n` escapados dentro do valor `private_key`; não os substitua por quebras de linha reais.

O endpoint público de saúde é `GET /health`. O frontend recebe somente a URL pública da API em `VITE_PAYMENTS_API_URL`; essa variável não é segredo.

## Homologação

1. No Mercado Pago Developers, crie/seleciona uma aplicação de teste e use o Access Token de teste.
2. Cadastre a URL pública da API como URL de notificações para eventos de pagamento e copie o segredo de assinatura gerado pelo Mercado Pago para `MERCADO_PAGO_WEBHOOK_SECRET`.
3. Cadastre o serviço `apps/payments-api` como recurso separado no Coolify, usando o repositório e branch de desenvolvimento. Selecione **Dockerfile**, contexto na raiz `/` e arquivo `Dockerfile`.
4. Configure a porta interna `8081` e o domínio HTTPS `apipagamento.kndevs.tech` no Coolify.
5. Na Hostinger, confirme que o registro DNS `apipagamento` aponta para o IP público do VPS.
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
