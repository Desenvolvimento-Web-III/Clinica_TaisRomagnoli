# Clínica Tais Romagnoli — fundação técnica

Monorepo do ambiente web da clínica. A entrega atual contém a fundação técnica e as primeiras telas
demonstrativas do produto, executadas somente em ambiente local.

## Stack

Node.js 22, npm Workspaces, React, TypeScript estrito, Vite, React Router, Tailwind CSS, PWA,
Firebase Web SDK modular, Cloud Functions v2 existentes, API Node auto-hospedada para pagamentos,
Mercado Pago Pix, Emulator Suite, Zod, Vitest, React Testing Library,
Playwright, Firebase Rules Unit Testing, ESLint, Prettier e GitHub Actions.

## Pré-requisitos e instalação

- Node.js 22.23.2 LTS (conforme `.nvmrc`) e npm 10 ou superior;
- Java 21 ou outra versão aceita pelo Firebase CLI, para os emuladores;
- navegador Chromium para o teste E2E.

```bash
npm ci
npx playwright install chromium
```

Para a primeira instalação, antes de existir o lockfile, use `npm install`. Consulte
[`docs/SETUP.md`](docs/SETUP.md) para instruções por sistema operacional e configuração local.

## Uso local

```bash
npm run dev          # frontend em modo desenvolvimento
npm run emulators    # Auth, Firestore, Functions, Hosting, Storage e Emulator UI
npm run dev:full     # frontend e emuladores em paralelo
npm run verify       # formatação, lint, tipos, testes, regras e builds
npm run test:e2e     # smoke test no Chromium
```

O projeto Firebase padrão é o fictício `demo-clinica-local`. Nenhum projeto real está conectado.
O frontend funciona como smoke test sem `.env`; para testar o SDK localmente, copie `.env.example`
para `apps/web/.env.local`. As chaves públicas de configuração do Firebase não substituem Security
Rules.

## Pagamento Pix (Mercado Pago)

O frontend pede ao serviço privado em `apps/payments-api` a criação da cobrança Pix. Essa API valida
a sessão Firebase, consulta o valor atual do serviço, cria um Pix dinâmico no Mercado Pago e confirma
o pagamento por webhook assinado. O código de pagamento é exibido ao cliente e a reserva só é
confirmada após a aprovação do provedor. Os segredos ficam no servidor Coolify; consulte
[`docs/MERCADO_PAGO_PIX.md`](docs/MERCADO_PAGO_PIX.md) para configurar e publicar a API no VPS.

## Estrutura

- `apps/web`: SPA React mobile-first e PWA;
- `apps/payments-api`: API Node privada para cobranças Pix dinâmicas e webhooks Mercado Pago;
- `functions`: backend técnico em Cloud Functions de segunda geração;
- `packages/shared`: contratos puros compartilhados;
- `tests/rules`: testes das Security Rules;
- `docs`: arquitetura, segurança, escopo e decisões de produto;
- `.vscode` e `clinica.code-workspace`: ambiente do Visual Studio Code;
- `firebase.json`, `firestore.rules` e `storage.rules`: infraestrutura local Firebase.

## Situação atual

O frontend oferece cadastro e login, catálogo de serviços e fluxo de agendamento. A nova integração
de pagamento implementa a API Pix privada do Mercado Pago em `apps/payments-api`; para funcionar em
produção, ainda depende de configurar credenciais no Coolify e publicar a API. O perfil do cliente
armazena CPF para identificação do pagador, sem pedir esse dado novamente durante o agendamento.

Consulte `docs/` para as partes que estão integradas ao Firebase e as funcionalidades que continuam
demonstrativas ou pendentes. A integração de pagamentos não deve expor credenciais no frontend.
