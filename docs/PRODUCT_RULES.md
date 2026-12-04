# Regras de produto já decididas

Este documento registra decisões; não representa funcionalidades implementadas.

- A aplicação será mobile-first.
- A área administrativa será acessível somente por conta autorizada.
- Clientes nunca acessarão dados administrativos.
- Agendamento feito pelo cliente exigirá sinal de 30%.
- O horário reservado pelo cliente para pagamento via Pix fica retido por 30 minutos; depois do vencimento da cobrança, a reserva expira e o horário volta a ficar disponível.
- A administradora poderá criar agendamento presencial sem sinal.
- Cancelamento será permitido com pelo menos três horas de antecedência.
- Não haverá estorno em dinheiro.
- O sinal poderá ser usado em reagendamento quando a antecedência for respeitada.
- Cancelamento tardio ou falta causará perda do sinal.
- Cliente recorrente é quem possui pelo menos dois atendimentos concluídos no mesmo mês.
- O contato por WhatsApp para lembretes e suporte da agenda continua assistido, abrindo uma mensagem pronta.
- Ao confirmar o pagamento Pix no backend e mudar o status do agendamento de `pendente` para `confirmado`, o sistema dispara automaticamente notificações de confirmação via webhook HTTP configurado (`WHATSAPP_WEBHOOK_URL`) para o WhatsApp do cliente (respeitando `preferenciasContato.whatsapp`) e da administradora (`configuracoes/geral.whatsapp`).
- Notificações internas poderão ser automáticas.
- O intervalo padrão será de 30 minutos.
- Terças e domingos são configurações atuais, nunca valores fixos no código.
- Somente o cliente dono da ficha e a administradora acessarão a ficha de avaliação.
- Clientes recém-cadastrados ou sem telefone/anamnese completos serão direcionados ao perfil; clientes com cadastro completo entrarão pela área de serviços.
- A ficha de anamnese completa é obrigatória para reservar qualquer serviço. O aviso de pendência permanece nas notificações até o salvamento confirmado pelo servidor.

## Indicadores administrativos previstos

1. Agendamentos do dia.
2. Clientes cadastrados.
3. Clientes recorrentes.
4. Atendimentos realizados no mês.
5. Cancelamentos e faltas.
6. Ocupação da agenda.
7. Valores recebidos e previstos.
8. Serviço mais agendado.
