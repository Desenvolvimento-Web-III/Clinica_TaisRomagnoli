# Contrato proposto: pagamento do sinal do agendamento

> **Estado: proposta para revisão de Matheus, Thalita e Thaís.** Os nomes de rotas abaixo são
> uma sugestão de interface entre o frontend e a API da clínica; não representam endpoints já
> implementados ou aprovados pelo time responsável pelo Mercado Pago.

## Objetivo e fonte de verdade

O cliente paga o sinal do agendamento (valor definido pelo backend com base no serviço persistido).
O frontend nunca decide o valor a cobrar e nunca marca um pagamento como aprovado. Na API atual, o
preço e o nome do serviço são lidos do documento persistido no Firestore; os valores de preço e nome
enviados pelo navegador não são usados quando o repositório de serviços está habilitado. O backend da
clínica mantém o Access Token do Mercado Pago, cria cobranças, valida Webhooks e atualiza o status
financeiro persistido. A confirmação do navegador ou o retorno inicial de um Pix não substitui a
confirmação do provedor.

## Fluxo proposto

1. O frontend solicita a criação de uma reserva autenticada à API da clínica. O servidor valida
   anamnese, serviço, valor, profissional e disponibilidade, e cria uma reserva pendente com
   expiração. Hoje a API usa 15 minutos por padrão.
2. Com o `agendamentoId` persistido, o frontend solicita uma cobrança do sinal selecionando `pix`
   ou `cartao`.
3. A API calcula o valor usando o registro do agendamento e cria o pagamento no Mercado Pago com
   referência externa ao agendamento e chave de idempotência.
4. Para Pix, a API devolve os dados reais do QR Code e sua expiração. Para cartão, o frontend usa
   o Brick seguro do provedor e envia somente o token de cartão gerado pelo Brick, nunca PAN/CVV.
5. A tela mostra `pendente` enquanto aguarda. Um Webhook autenticado e validado pela API atualiza
   o pagamento; a API confere também ID do pagamento, agendamento, valor, moeda e referência.
6. O frontend consulta/atualiza o status pela API. Só exibe pagamento aprovado quando o estado
   persistido disser `pago` (mapeado pelo backend a partir do estado aprovado do Mercado Pago).
   Rejeição, cancelamento ou expiração não confirmam o pagamento.
7. Se a reserva expirar sem pagamento aprovado, o horário volta a ficar disponível. Repetir uma
   solicitação com a mesma chave de idempotência não pode criar cobrança duplicada.

## Interface HTTP sugerida (a confirmar pelo time)

### Criar pagamento

`POST /pagamentos/iniciar`

```json
{
  "agendamentoId": "agendamento-persistido",
  "metodo": "pix"
}
```

Para cartão, o método permanece `cartao` e o corpo deve incluir o token de cartão do Brick,
parcelas e identificador do meio de pagamento conforme o contrato do SDK. Não enviar número do
cartão, validade ou CVV para a API da clínica.

Resposta de referência:

```json
{
  "pagamentoId": "id-do-pagamento-no-provedor",
  "agendamentoId": "agendamento-persistido",
  "status": "pendente",
  "valorEmCentavos": 5100,
  "pix": {
    "qrCode": "payload-real-copia-e-cola",
    "qrCodeBase64": "imagem-base64",
    "expiraEm": "2026-11-30T20:00:00.000Z"
  }
}
```

O objeto `pix` só existe para Pix. Valor e `agendamentoId` são apresentados no exemplo para
explicitar o formato; ambos devem ser derivados/conferidos no backend.

### Consultar estado

`GET /pagamentos/{pagamentoId}` (ou consulta por `agendamentoId`, a definir)

```json
{
  "pagamentoId": "id-do-pagamento-no-provedor",
  "agendamentoId": "agendamento-persistido",
  "status": "pendente",
  "valorEmCentavos": 5100,
  "atualizadoEm": "2026-11-30T19:45:00.000Z"
}
```

Estados sugeridos na API da clínica: `pendente`, `pago`, `recusado`, `cancelado`, `expirado` e
`estornado`. O estado aprovado do Mercado Pago deve ser mapeado para `pago`; uma solicitação HTTP
aceita pelo provedor deve continuar pendente até a confirmação assíncrona confiável. Isenções
administrativas continuam identificadas pelo campo `sinalIsento` do agendamento.

## Requisitos de segurança e consistência

- Autenticar as rotas de iniciar/consultar e autorizar o dono do agendamento (ou administradora).
- Manter Access Token e segredo de Webhook apenas como segredos de runtime do backend no Coolify.
- Validar a assinatura do Webhook, buscar o pagamento diretamente no Mercado Pago e processar
  notificações idempotentemente.
- Validar que moeda, valor, referência e agendamento correspondem ao registro persistido antes de
  confirmar o pagamento.
- Registrar `pagamentoId`, `agendamentoId`, método, valor, status e timestamps para auditoria; não
  registrar dados sensíveis do cartão.
- Se o Webhook chegar repetido ou fora de ordem, não regredir um pagamento aprovado nem duplicar
  registros/efeitos colaterais.
- Cancelamento do agendamento deve coordenar com a cobrança: definir com o time se cancela uma
  cobrança pendente e como tratar cancelamento após aprovação, estorno e sinal retido.
- Hoje, o cancelamento da reserva aplica as regras de antecedência e sinal retido ao agendamento,
  mas não chama uma operação do provedor. O backend de pagamentos deve definir e implementar essa
  coordenação antes da integração ir para produção.
- Para as telas exibirem o financeiro sem inferências, o registro do agendamento deve expor
  `statusPagamento` e `valorSinalPagoEmCentavos`; até isso existir, o app considera o pagamento
  pendente (exceto sinal isento) e não afirma que houve pagamento.

## Pontos para fechar com o time antes de integrar

- Rotas finais, nomes de campos e códigos HTTP de erro.
- Se o backend cria a reserva antes da cobrança ou se uma rota única faz as duas operações.
- Método de consulta/atualização de estado no frontend e comportamento após recusa.
- Duração da reserva e o processo servidor que libera horários após expiração.
- Regra de cancelamento/estorno e impacto em `status` do agendamento.
- Valor e arredondamento: o serviço persistido e o backend são a autoridade; os valores do frontend
  são apenas apresentação.

## Situação atual do app

Enquanto o contrato não estiver implementado e aprovado, o frontend não deve exibir QR Code,
linha digitável ou formulário próprio de cartão como se fossem reais, nem criar uma reserva que
fique sem meio de pagamento. Esta proposta não configura credenciais, não chama o Mercado Pago e
não substitui a implementação do backend pela equipe responsável.
