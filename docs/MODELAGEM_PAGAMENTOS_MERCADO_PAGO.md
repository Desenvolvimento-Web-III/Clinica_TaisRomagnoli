# Modelagem de Pagamentos — Integração API Mercado Pago

Este documento especifica a modelagem conceitual, lógica, contratual e de segurança do domínio de pagamentos da **Clínica Tais Romagnoli**, preparada para integração com a **API do Mercado Pago** (Payments API v1 — Pix, Cartão de Crédito/Débito e Boleto) mantendo integral conformidade com as regras de produto vigentes em [`PRODUCT_RULES.md`](./PRODUCT_RULES.md) e as diretrizes de [`SECURITY.md`](./SECURITY.md).

> **Escopo desta entrega:** Esta especificação cobre a modelagem de dados, os contratos tipados (`@clinica/shared`), os índices compostos e as Firestore Security Rules. Credenciais reais (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`), chamadas HTTP de produção e deploy permanecem fora desta entrega até autorização explícita.

---

## 1. Regras de Produto Aplicadas a Pagamentos

1. **Sinal obrigatório de 30%:** Todo agendamento criado pelo cliente no aplicativo exige pagamento prévio de **30%** do valor do serviço para confirmar a reserva.
2. **Saldo restante de 70%:** O saldo remanescente é liquidado no dia do atendimento (via Mercado Pago ou presencialmente na clínica).
3. **Isenção de sinal presencial:** Agendamentos criados diretamente pela administradora (`origem: "presencial_admin"`) podem ser registrados com `sinalIsento: true`.
4. **Sem estorno em dinheiro (regra de cancelamento ≥ 3h):** Quando o cliente cancela com pelo menos **3 horas** de antecedência, o valor do sinal **não é estornado em dinheiro**; ele é convertido em um **crédito de sinal** (`/creditos_sinal/{creditoId}`) vinculado ao cliente para reaproveitamento em reagendamento.
5. **Perda do sinal (cancelamento tardio ou falta):** Cancelamentos com menos de 3 horas de antecedência ou ausência (`falta`) resultam em retenção definitiva do sinal (`status: "retido"`).
6. **Precisão monetária:** Todos os valores no domínio e no Firestore são armazenados como **inteiros em centavos** (ex.: `R$ 180,00` = `18000`). A conversão para número decimal (`transaction_amount: 180.00`) ocorre exclusivamente na fronteira com a API do Mercado Pago.
7. **Backend confiável como única autoridade financeira:** O frontend **nunca** calcula preço oficial, **nunca** escreve diretamente nas coleções financeiras e **nunca** detém `MP_ACCESS_TOKEN` ou `MP_WEBHOOK_SECRET`.

---

## 2. Diagrama Entidade-Relacionamento (DER)

```mermaid
erDiagram
    CLIENTES ||--o{ AGENDAMENTOS : "solicita"
    SERVICOS ||--o{ AGENDAMENTOS : "define_valor_e_duracao"
    AGENDAMENTOS ||--o{ PAGAMENTOS : "origina_cobrancas"
    CLIENTES ||--o{ PAGAMENTOS : "paga"
    PAGAMENTOS ||--o{ TRANSACOES_PAGAMENTO : "registra_tentativas_mp"
    PAGAMENTOS ||--o{ CREDITOS_SINAL : "converte_em_credito"
    CLIENTES ||--o{ CREDITOS_SINAL : "possui_credito"
    AGENDAMENTOS ||--o| CREDITOS_SINAL : "reutiliza_no_reagendamento"
    WEBHOOKS_PAGAMENTO }o--o| PAGAMENTOS : "concilia_status"
    PAGAMENTOS ||--o{ AUDITORIA : "gera_trilha"

    CLIENTES {
        string uid PK
        string nome
        string email
        string telefone
        string status
    }

    SERVICOS {
        string id PK
        string nome
        int precoEmCentavos
        int sinalPercentual
        boolean ativo
    }

    AGENDAMENTOS {
        string id PK
        string clienteId FK
        string servicoId FK
        string profissionalId FK
        string cobrancaSinalId FK
        string status
        int valorTotalEmCentavos
        int valorSinalEmCentavos
        int saldoRestanteEmCentavos
        boolean sinalIsento
        boolean sinalRetido
        boolean sinalDisponivelReagendamento
    }

    PAGAMENTOS {
        string id PK
        string clienteId FK
        string agendamentoId FK
        string servicoId FK
        string tipoCobranca "sinal | saldo_restante | valor_integral"
        string provedor "mercado_pago | manual_presencial | simulado"
        string metodoPagamento "pix | cartao | boleto | dinheiro | presencial"
        string status
        int valorTotalEmCentavos
        int percentualSinal
        int valorSinalEmCentavos
        int saldoRestanteEmCentavos
        object mercadoPago "mpPaymentId, externalReference, idempotencyKey, mpStatus..."
        string creditoSinalId FK
        string expiraEmIso
        string pagoEm
        string createdAt
        string updatedAt
    }

    TRANSACOES_PAGAMENTO {
        string id PK
        string pagamentoId FK
        string mpPaymentId
        string idempotencyKey
        string mpStatus
        string mpStatusDetail
        string paymentMethodId
        string paymentTypeId
        int valorEmCentavos
        int valorLiquidoEmCentavos
        int taxaGatewayEmCentavos
        int parcelas
        string criadoEm
    }

    CREDITOS_SINAL {
        string id PK
        string clienteId FK
        string pagamentoOrigemId FK
        string agendamentoOrigemId FK
        string agendamentoDestinoId FK
        int valorEmCentavos
        string status "disponivel | utilizado | expirado | cancelado"
        string geradoEm
        string utilizadoEm
        string expiraEm
    }

    WEBHOOKS_PAGAMENTO {
        string id PK
        string mpEventId
        string mpPaymentId
        string requestId
        string action
        string type
        boolean liveMode
        boolean assinaturaValida
        string statusProcessamento "recebido | processado | ignorado | erro"
        string pagamentoId FK
        string recebidoEm
        string processadoEm
    }
```

---

## 3. Ciclo de Vida e Mapeamento de Status (Mercado Pago → Domínio)

### 3.1 Máquina de Estados de `/pagamentos/{pagamentoId}`

```mermaid
stateDiagram-v2
    [*] --> pendente : Cobrança criada (Pix / Boleto / Checkout)
    [*] --> em_processamento : Cartão enviado para análise antifraude MP

    pendente --> em_processamento : MP status in_process / authorized
    pendente --> pago : MP webhook approved
    pendente --> recusado : MP webhook rejected
    pendente --> expirado : Prazo da reserva/Pix expirado
    pendente --> cancelado : Cancelamento antes do pagamento

    em_processamento --> pago : MP webhook approved
    em_processamento --> recusado : MP webhook rejected
    em_processamento --> cancelado : MP webhook cancelled

    recusado --> pendente : Nova tentativa de pagamento dentro da janela

    pago --> credito_disponivel : Cancelamento pelo cliente com >= 3h antecedência
    pago --> retido : Cancelamento tardio (< 3h) ou falta
    pago --> estornado : Exceção administrativa / chargeback MP

    credito_disponivel --> credito_utilizado : Aplicado em reagendamento
    credito_disponivel --> expirado : Validade do crédito expirada
```

### 3.2 Tabela de Mapeamento Oficial da API do Mercado Pago

| `status` no Mercado Pago | Significado no Mercado Pago                    | `status` no Domínio da Clínica | Efeito no Agendamento                               |
| :----------------------- | :--------------------------------------------- | :----------------------------- | :-------------------------------------------------- |
| `pending`                | Aguardando pagamento (ex.: Pix/Boleto gerado)  | `pendente`                     | Mantém reserva temporária ativa até `expiraEmIso`   |
| `in_process`             | Pagamento em análise de risco/processamento    | `em_processamento`             | Mantém reserva bloqueada aguardando desfecho        |
| `authorized`             | Pré-autorizado no cartão, ainda não capturado  | `em_processamento`             | Aguarda captura definitiva                          |
| `in_mediation`           | Disputa aberta pelo pagador                    | `em_processamento`             | Sinaliza alerta administrativo para análise         |
| `approved`               | Pagamento aprovado e creditado                 | `pago`                         | Confirma agendamento (`status: "confirmado"`)       |
| `rejected`               | Pagamento recusado (saldo, antifraude, cartão) | `recusado`                     | Mantém `pendente` se janela de reserva ainda válida |
| `cancelled`              | Cancelado por expiração ou ação manual no MP   | `cancelado`                    | Libera horário se reserva ainda pendente            |
| `refunded`               | Devolvido ao pagador (exceção administrativa)  | `estornado`                    | Registra auditoria financeira obrigatória           |
| `charged_back`           | Contestação de cartão (chargeback)             | `estornado`                    | Registra auditoria crítica e alerta administrativo  |

> **Nota sobre regra de produto:** A API do Mercado Pago suporta estornos (`refunded`), porém o aplicativo **não expõe autoatendimento de estorno em dinheiro** ao cliente, respeitando `PRODUCT_RULES.md`. O status `estornado` existe exclusivamente para conciliar exceções administrativas ou eventos de `charged_back` vindos do gateway.

---

## 4. Fluxos de Integração com a API do Mercado Pago

### 4.1 Criação da Cobrança de Sinal de 30% (Pix / Cartão / Boleto)

```mermaid
sequenceDiagram
    actor Cliente as Cliente (PWA)
    participant API as Backend Confiável (Coolify / Functions)
    participant FS as Cloud Firestore
    participant MP as API Mercado Pago (/v1/payments)

    Cliente->>API: POST /gerarCobrancaSinal (Bearer ID Token, servicoId, agendamentoId, metodo)
    API->>FS: Valida Firebase ID Token, serviço ativo, preço oficial e reserva não expirada
    API->>API: Calcula sinal 30% em centavos e gera cobrancaId + X-Idempotency-Key
    API->>MP: POST /v1/payments (Authorization: Bearer MP_ACCESS_TOKEN, X-Idempotency-Key, external_reference=cobrancaId)
    MP-->>API: 201 Created (id, status, point_of_interaction.transaction_data.qr_code / ticket_url)
    API->>FS: Batch write em /pagamentos/{id}, /pagamentos/{id}/transacoes/{txId} e /clientes/{uid}/pagamentos/{id}
    API->>FS: Registra trilha em /auditoria/{logId}
    API-->>Cliente: 201 Created (dados públicos da cobrança: qrCode, qrCodeBase64, ticketUrl, expiraEmIso)
    Cliente->>FS: onSnapshot(/pagamentos/{id}) para acompanhar confirmação em tempo real
```

### 4.2 Recebimento e Conciliação de Webhook do Mercado Pago

```mermaid
sequenceDiagram
    participant MP as Mercado Pago Webhooks
    participant API as Backend Confiável (POST /webhooks/mercado-pago)
    participant FS as Cloud Firestore

    MP->>API: POST /webhooks/mercado-pago (headers: x-signature, x-request-id; body: { action, type, data.id })
    API->>API: Valida HMAC-SHA256 de x-signature com MP_WEBHOOK_SECRET
    alt Assinatura inválida
        API->>FS: Registra tentativa rejeitada em /webhooks_pagamento/{eventoId}
        API-->>MP: 401 Unauthorized
    else Assinatura válida
        API->>FS: Verifica deduplicação idempotente em /webhooks_pagamento/{eventoId}
        API->>MP: GET /v1/payments/{data.id} (confirma estado oficial na fonte)
        MP-->>API: 200 OK (status, status_detail, external_reference, transaction_amount, fee_details)
        API->>FS: Transação atômica: atualiza /pagamentos/{external_reference}, grava /transacoes/{txId}, atualiza /clientes/{uid}/pagamentos/{id}
        alt status == approved
            API->>FS: Atualiza /agendamentos/{agendamentoId} para status="confirmado" e limpa reservaExpiraEm
        end
        API->>FS: Marca /webhooks_pagamento/{eventoId} como statusProcessamento="processado"
        API-->>MP: 200 OK
    end
```

### 4.3 Cancelamento no Prazo (≥ 3h) e Reaproveitamento de Crédito

```mermaid
sequenceDiagram
    actor Cliente as Cliente (PWA)
    participant API as Backend Confiável
    participant FS as Cloud Firestore

    Cliente->>API: POST /cancelarAgendamento (agendamentoId)
    API->>FS: Verifica antecedência (>= 3 horas) e pagamento de sinal aprovado
    API->>FS: Transação atômica:
    Note over API,FS: 1. /agendamentos/{id}: status="cancelado", sinalRetido=false, sinalDisponivelReagendamento=true<br/>2. /pagamentos/{cobrancaId}: status="credito_disponivel", creditoSinalId=credId<br/>3. /creditos_sinal/{credId}: status="disponivel", valorEmCentavos=valorSinal<br/>4. /clientes/{uid}/pagamentos/{cobrancaId}: espelha status atualizado
    API-->>Cliente: 200 OK (crédito disponível para reagendamento, sem estorno em dinheiro)
```

---

## 5. Estrutura de Coleções no Cloud Firestore

### 5.1 `/pagamentos/{pagamentoId}` (Coleção Raiz — Fonte Primária)

- **Propósito:** Documento principal de cada cobrança (sinal de 30%, saldo restante de 70% ou valor integral), correlacionado com o Mercado Pago via `external_reference = pagamentoId`.
- **Leitura:** Administradora (`isAdmin()`) ou cliente titular (`resource.data.clienteId == request.auth.uid`).
- **Escrita client-side:** **Bloqueada (`false`)** — somente backend confiável via Admin SDK.
- **Campos principais:**
  - Identificação e vínculos: `id`, `clienteId`, `clienteNome`, `clienteEmail`, `servicoId`, `servicoNome`, `agendamentoId`, `creditoSinalId`.
  - Classificação: `tipoCobranca` (`sinal | saldo_restante | valor_integral`), `provedor` (`mercado_pago | manual_presencial | simulado`), `metodoPagamento`.
  - Valores (em centavos inteiros): `valorTotalEmCentavos`, `percentualSinal`, `valorSinalEmCentavos`, `saldoRestanteEmCentavos`.
  - Estado e prazos: `status`, `expiraEmIso`, `pagoEm`, `retidoEm`, `estornadoEm`, `createdAt`, `updatedAt`.
  - Instruções de checkout: `dadosCobranca` (`metodo`, `codigoPixCopiaECola`, `qrCodeBase64`, `linhaDigitavelBoleto`, `ticketUrl`, `checkoutUrl`, `instrucoes`).
  - Metadados Mercado Pago: `mercadoPago` (`mpPaymentId`, `mpPreferenceId`, `externalReference`, `idempotencyKey`, `mpStatus`, `mpStatusDetail`, `paymentMethodId`, `paymentTypeId`, `installments`, `transactionAmount`, `netReceivedAmount`, `feeAmount`, `dateOfExpiration`, `dateApproved`, `liveMode`).

### 5.2 `/pagamentos/{pagamentoId}/transacoes/{transacaoId}` (Subcoleção de Conciliação)

- **Propósito:** Histórico imutável de cada tentativa de cobrança ou evento financeiro enviado/recebido do Mercado Pago (incluindo taxas de intermediação, valor líquido recebido, parcelas e `idempotencyKey`).
- **Leitura:** **Exclusiva da administradora (`isAdmin()`)**.
- **Escrita client-side:** **Bloqueada (`false`)**.

### 5.3 `/clientes/{uid}/pagamentos/{paymentId}` (Projeção Administrativa do Perfil)

- **Propósito:** Espelho consolidado mantido pelo backend para exibição rápida na aba financeira do perfil administrativo do cliente (já existente na arquitetura atual).
- **Leitura:** **Exclusiva da administradora (`isAdmin()`)** — preservando compatibilidade com [`SECURITY.md`](./SECURITY.md) e testes de regras existentes.
- **Escrita client-side:** **Bloqueada (`false`)**.

### 5.4 `/creditos_sinal/{creditoId}` (Carteira de Créditos de Reagendamento)

- **Propósito:** Rastreia de forma auditável sinais de 30% convertidos em crédito por cancelamento com antecedência ≥ 3 horas, evitando reutilização dupla do mesmo sinal.
- **Leitura:** Administradora (`isAdmin()`) ou cliente titular (`resource.data.clienteId == request.auth.uid`).
- **Escrita client-side:** **Bloqueada (`false`)**.

### 5.5 `/webhooks_pagamento/{eventoId}` (Idempotência e Auditoria de Webhooks MP)

- **Propósito:** Armazena metadados de cada notificação recebida do Mercado Pago (`x-request-id`, validação da assinatura `x-signature`, `mpPaymentId`, `action`, `statusProcessamento`) para garantir processamento **exatamente uma vez** (_idempotency_) e rastreabilidade de falhas.
- **Leitura:** **Exclusiva da administradora (`isAdmin()`)**.
- **Escrita client-side:** **Bloqueada (`false`)**.

---

## 6. Requisitos de Segurança para a Integração Mercado Pago

1. **Segredos estritamente no servidor:**
   - `MP_ACCESS_TOKEN`: obrigatório apenas em variável de ambiente secreta no backend (Coolify / Secret Manager). Proibido usar prefixo `VITE_`.
   - `MP_WEBHOOK_SECRET`: segredo de assinatura de webhooks configurado no painel de desenvolvedor do Mercado Pago, validado exclusivamente no backend.
   - `MP_PUBLIC_KEY` (opcional): única chave que pode ser exposta ao navegador caso seja adotado Checkout Transparente / Payment Bricks para tokenização de cartão no cliente (jamais trafegar número de cartão ou CVV pelo backend da clínica — apenas o `card_token` tokenizado pelo SDK do Mercado Pago).
2. **Validação obrigatória de Webhook (`x-signature`):**
   - O header `x-signature` traz `ts=<timestamp>,v1=<hmac_hex>`.
   - O manifesto oficial validado via `HMAC-SHA256(MP_WEBHOOK_SECRET)` segue o formato:
     `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
   - Comparação em tempo constante (`crypto.timingSafeEqual`) para evitar _timing attacks_.
3. **Consulta na fonte (_Verify-on-Read_):**
   - Mesmo após validar `x-signature`, o backend **sempre** consulta `GET https://api.mercadopago.com/v1/payments/{data.id}` para confirmar `status`, `transaction_amount` e `external_reference` antes de confirmar qualquer agendamento.
4. **Idempotência dupla:**
   - Na criação da cobrança: enviar header `X-Idempotency-Key` determinístico por tentativa.
   - No recebimento de webhooks: usar chave de deduplicação em `/webhooks_pagamento/{eventoId}` dentro de transação do Firestore.
5. **Proibição de manipulação client-side:**
   - Todas as coleções financeiras possuem `allow write: if false` em [`firestore.rules`](../firestore.rules). Nem mesmo uma conta `admin` consegue forjar diretamente uma transação financeira pelo navegador sem passar pela API autenticada e auditada.

---

## 7. Índices Compostos no Firestore

Configurados em [`firestore.indexes.json`](../firestore.indexes.json) para suportar consultas de negócio sem leitura integral de coleções:

| Coleção              | Campos do Índice                                | Uso Principal                                                |
| :------------------- | :---------------------------------------------- | :----------------------------------------------------------- |
| `pagamentos`         | `agendamentoId ASC`, `createdAt DESC`           | Listar cobranças vinculadas a um agendamento                 |
| `pagamentos`         | `clienteId ASC`, `createdAt DESC`               | Histórico de cobranças do cliente autenticado                |
| `pagamentos`         | `clienteId ASC`, `status ASC`, `createdAt DESC` | Filtrar cobranças pendentes/pagas por cliente                |
| `pagamentos`         | `status ASC`, `expiraEmIso ASC`                 | Rotina de expiração de cobranças Pix/Boleto vencidas         |
| `creditos_sinal`     | `clienteId ASC`, `status ASC`, `geradoEm DESC`  | Consultar créditos de sinal disponíveis para reagendamento   |
| `webhooks_pagamento` | `statusProcessamento ASC`, `recebidoEm DESC`    | Painel de conciliação e reprocessamento de webhooks com erro |
| `webhooks_pagamento` | `mpPaymentId ASC`, `recebidoEm DESC`            | Rastrear histórico de eventos por pagamento do Mercado Pago  |
