# Arquitetura

## Visão geral

O frontend é uma SPA React mobile-first, distribuível como PWA pelo Vite. O Firebase será a
infraestrutura de Authentication, Firestore, Storage, Hosting e Cloud Functions. A execução local usa
exclusivamente o projeto fictício `demo-clinica-local` e o Emulator Suite.

O código do frontend será organizado por `features` conforme o produto crescer. Elementos realmente
genéricos ficam em `components/ui`, enquanto acesso ao Firebase fica em `lib/firebase`. Cloud
Functions de segunda geração existentes continuam servindo as operações já implantadas. Contratos puros comuns ao
frontend e backend ficam em `@clinica/shared`; componentes React, Firebase e infraestrutura não.

Solicitações iniciais de agendamento são gravadas pelo SDK web diretamente em `/agendamentos`, com
validação nas Security Rules contra o perfil do cliente e o serviço ativo. A confirmação do sinal via
Pix é processada pela API Node auto-hospedada em `apps/payments-api`, destinada ao VPS via Coolify, sem
Cloud Functions. Ela valida o Firebase ID token, confere preço e sinal com o catálogo do Firestore,
cria a cobrança Pix no Mercado Pago com idempotência e confirma o pagamento somente após consultar
o provedor a partir de um webhook assinado. O sinal confirmado é persistido em `/pagamentos`; o
agendamento só muda para `confirmado` quando o pagamento é aprovado e não há liberação médica
pendente. A verificação do horário ainda não é transacional no momento de criação da solicitação.
Sem Functions, a disponibilidade do cliente usa a configuração da clínica e o cache local. Uma
consulta segura dos horários ocupados por todos os clientes exige uma projeção sem dados pessoais,
que ainda não existe.

As telas administrativas de bloqueios de agenda e horários fixos leem e gravam diretamente em
`/bloqueios_agenda` e `/horarios_fixos` pelo SDK web. Essas coleções são autorizadas nas Security
Rules: a criação valida o formato do registro e o perfil do cliente, e somente a administradora pode
alterar ou excluir registros. O frontend não usa as Cloud Functions correspondentes, que continuam
no backend mas não estão implantadas no projeto Firebase atual.

O reaproveitamento do sinal de cancelamento no prazo não usa Cloud Functions: o SDK web cria o novo
agendamento e marca o crédito de origem como consumido na mesma transação do Firestore. As Security
Rules só aceitam a operação quando o crédito pertence ao mesmo cliente, veio de um agendamento
cancelado no prazo com sinal confirmado e ainda disponível, e o novo agendamento referencia a origem.
Isso impede reaproveitamento duplicado. Cancelamentos dentro do prazo sem sinal confirmado não geram
crédito; o novo agendamento continua pendente até a confirmação administrativa já existente.

## Autorização futura

A proteção deverá existir em quatro níveis complementares: interface, rotas, Functions e Firebase
Security Rules. Ocultar elementos no navegador não constitui autorização. Os papéis iniciais são
`admin` e `client`; o papel `professional` poderá ser criado futuramente. Custom Claims serão atribuídas
somente pelo backend.

O início prevê uma profissional, mas entidades dependentes de profissional deverão estar preparadas
para `professionalId`, sem prender o domínio a uma única pessoa. O modelo de dados definitivo ainda
não foi validado. Somente os caminhos necessários às entregas aprovadas são abertos nas regras: o
cadastro básico pode ser consultado pelo proprietário e pela administradora; histórico e pagamentos
do perfil administrativo são restritos à administradora; e a anamnese pode ser lida apenas pelo
cliente proprietário e pela administradora. As demais operações continuam bloqueadas por padrão.
