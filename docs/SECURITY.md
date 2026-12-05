# Segurança

- A autorização será baseada em papéis. Os papéis iniciais previstos são `admin` e `client`.
- Custom Claims serão atribuídas exclusivamente por backend confiável, nunca pelo frontend. Para
  compatibilidade com a base existente, Security Rules também reconhecem como administradora a
  conta autenticada cujo UID tenha um documento `/admins/{uid}` com `role: "admin"`. Essa coleção
  permanece sem escrita client-side (deny all); sua manutenção deve ocorrer pelo Console Firebase
  ou por backend confiável.
- A rota administrativa será protegida na interface e no roteamento, sem depender apenas disso.
- Operações privilegiadas validarão autenticação e autorização no backend confiável.
- Firestore e Storage terão autorização independente nas Security Rules.
- A ficha de avaliação terá acesso restrito ao cliente proprietário e à administradora.
- Service accounts, chaves privadas, tokens administrativos e segredos de pagamento são proibidos no frontend.
- A API no Coolify usa uma service account dedicada, configurada em variável secreta de runtime; a
  chave nunca é incluída no repositório nem nas variáveis `VITE_*` do frontend. A credencial atual
  precisa de `roles/datastore.user` para salvar anamneses e atualizar agendamentos; esse papel concede
  leitura e escrita dos dados do Firestore no projeto inteiro. O Admin SDK ignora Firestore Security
  Rules, por isso a API valida o token Firebase e exige autorização administrativa em toda rota de
  escrita. Não reutilize essa credencial fora do serviço nem a exponha ao navegador.
- O cadastro básico é legível pelo cliente proprietário e pela administradora; listagens são
  administrativas.
- O CPF é gravado no perfil `/clientes/{uid}` somente pelo titular. As Security Rules aceitam o
  campo vazio ou uma sequência normalizada de 11 dígitos e recusam outros formatos; a validação dos
  dígitos verificadores ocorre no fluxo de pagamento antes do envio ao provedor.
- Histórico e pagamentos do perfil administrativo são legíveis somente pela administradora.
- A anamnese é legível somente pelo cliente proprietário e pela administradora.
- Documentos de liberação médica ficam em um caminho do Firebase Storage por cliente; a escrita é restrita ao próprio cliente, com limite de 10 MB e MIME PDF/JPEG/PNG. A leitura direta é restrita ao proprietário e a tokens com custom claim administrativa; o acesso administrativo requer `role: "admin"` ou `admin: true`.
- Escritas em histórico, pagamentos e anamnese permanecem bloqueadas até a validação dos fluxos
  responsáveis por esses dados.
- A modelagem de pagamentos para integração com a API do Mercado Pago
  ([`MODELAGEM_PAGAMENTOS_MERCADO_PAGO.md`](MODELAGEM_PAGAMENTOS_MERCADO_PAGO.md)) mantém escrita
  client-side estritamente bloqueada (`allow write: if false`) em `/pagamentos`,
  `/pagamentos/{id}/transacoes`, `/creditos_sinal` e `/webhooks_pagamento`. O cliente autenticado
  pode ler somente suas próprias cobranças em `/pagamentos` e seus próprios créditos em
  `/creditos_sinal`; transações de conciliação do gateway, projeções administrativas
  (`/clientes/{uid}/pagamentos`) e eventos de webhook permanecem exclusivos da administradora.
  Credenciais (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`) nunca podem ser expostas no frontend.
- Todo caminho não autorizado explicitamente permanece `deny all`.
- Configurações públicas do Firebase identificam o projeto, mas não substituem Security Rules.
- A criação direta de agendamentos aceita somente solicitações pendentes, valida titular/admin,
  dados pessoais copiados do perfil e a existência/atividade do serviço. Como o catálogo ainda possui
  formatos legados de preço/duração, esses valores são snapshots enviados pelo cliente e precisam ser
  conferidos pela administradora. As regras não confirmam horário livre, ficha médica nem pagamento.
- A fila de lembretes assistidos grava somente o status, mensagem personalizada e data do agendamento
  em `/fila_lembretes/{agendamentoId}`. A leitura e a escrita são exclusivas da administradora nas
  Security Rules; clientes e usuários anônimos não podem acessar a fila. O contato permanece manual,
  iniciado pela administradora no WhatsApp, sem automação ou Cloud Functions.

LGPD, consentimento, retenção, minimização de dados, trilhas de auditoria e resposta a incidentes são
requisitos futuros que deverão ser detalhados antes do tratamento de dados reais.
