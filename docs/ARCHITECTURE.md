# Arquitetura

## Visão geral

O frontend é uma SPA React mobile-first, distribuível como PWA pelo Vite. Firebase fornece
Authentication, Firestore e Storage. A API HTTP roda como serviço Node separado no Coolify para que
as operações do painel não dependam da implantação de Cloud Functions. A execução local usa o
projeto fictício `demo-clinica-local` e o Emulator Suite.

O código do frontend será organizado por `features` conforme o produto crescer. Elementos realmente
genéricos ficam em `components/ui`, enquanto acesso ao Firebase fica em `lib/firebase`. Cloud
Functions permanecem para operações ainda não migradas. A API HTTP no Coolify atende a consulta de
disponibilidade, o salvamento da anamnese, o cancelamento de agendamentos, a atualização
administrativa do status e a consulta autenticada dos indicadores.
Contratos puros comuns ao frontend e backend ficam em `@clinica/shared`; componentes React, Firebase
e infraestrutura não.

Clientes e administradores criam e reagendam pela API do Coolify. O servidor verifica a ficha e as regras de agenda e grava a reserva e a notificação em uma transação por profissional. As regras bloqueiam a criação direta na coleção raiz.

O endpoint de disponibilidade no Coolify consulta no servidor os agendamentos, bloqueios e horários
fixos; ao navegador retorna somente os slots livres, sem dados pessoais de outros clientes. A mesma
API valida o token Firebase e o papel administrativo antes de mudar o status de um agendamento,
reutilizando a máquina de estados, as verificações clínicas, as notificações e a auditoria do backend.

As telas administrativas de bloqueios de agenda e horários fixos leem e gravam diretamente em
`/bloqueios_agenda` e `/horarios_fixos` pelo SDK web. Essas coleções são autorizadas nas Security
Rules: a criação valida o formato do registro e o perfil do cliente, e somente a administradora pode
alterar ou excluir registros. O frontend não usa as Cloud Functions correspondentes, que continuam
no backend mas não estão implantadas no projeto Firebase atual.

As solicitações de liberação médica passam pela API HTTP no Coolify, que valida o papel administrativo,
atualiza a ficha e cria uma notificação interna para o cliente. O cliente envia o documento solicitado
diretamente ao Firebase Storage; a API valida a titularidade, a solicitação pendente e registra os
metadados na ficha. O documento fica acessível ao cliente proprietário e à administradora autorizada
pelas Storage Security Rules.

## Autorização futura

A proteção deverá existir em quatro níveis complementares: interface, rotas, backend confiável e Firebase
Security Rules. Ocultar elementos no navegador não constitui autorização. Os papéis iniciais são
`admin` e `client`; o papel `professional` poderá ser criado futuramente. Custom Claims serão atribuídas
somente pelo backend.

O início prevê uma profissional, mas entidades dependentes de profissional deverão estar preparadas
para `professionalId`, sem prender o domínio a uma única pessoa. O modelo de dados definitivo ainda
não foi validado. Somente os caminhos necessários às entregas aprovadas são abertos nas regras: o
cadastro básico pode ser consultado pelo proprietário e pela administradora; histórico e pagamentos
do perfil administrativo são restritos à administradora; e a anamnese pode ser lida apenas pelo
cliente proprietário e pela administradora. As demais operações continuam bloqueadas por padrão.
