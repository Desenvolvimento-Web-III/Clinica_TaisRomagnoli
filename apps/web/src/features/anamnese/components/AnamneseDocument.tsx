import type { ReactNode } from 'react';
import { REGIOES_CORPO_OPCOES } from '../data/initial-anamnese';
import type { CondicaoSaudeItem, FichaAnamneseData } from '../types/anamnese';

const NAO_INFORMADO = 'Não informado';

const CONDICOES = [
  ['gestanteOuLactante', 'Gestante ou lactante'],
  ['problemasCirculatorios', 'Problemas circulatórios'],
  ['doencasCardiacas', 'Doenças cardíacas'],
  ['lesoesOuCirurgias', 'Lesões ou cirurgias'],
  ['alergiasProdutos', 'Alergias a produtos'],
  ['problemasPele', 'Problemas de pele'],
  ['tratamentoOncologico', 'Tratamento oncológico'],
  ['usoMedicamentos', 'Uso de medicamentos'],
] as const;

const PRESSAO: Record<string, string> = {
  suave: 'Suave (relaxamento delicado)',
  moderada: 'Moderada (equilíbrio e conforto)',
  firme: 'Firme / Forte (descontraturante e nós)',
};

const EXPERIENCIA: Record<string, string> = {
  primeira_vez: 'É a primeira vez fazendo massagem',
  eventual: 'Já fez massagem algumas vezes',
  frequente: 'Tem o hábito frequente de fazer massagens',
};

const ATIVIDADE: Record<string, string> = {
  sedentario: 'Não pratica atividades físicas no momento',
  leve: 'Leve a moderada (1 a 2 vezes por semana)',
  regular: 'Regular (3 a 4 vezes por semana)',
  intensa: 'Intensa (5 ou mais vezes por semana)',
};

function descreverCondicao(item?: CondicaoSaudeItem) {
  if (!item) return NAO_INFORMADO;
  if (!item.resposta) return 'Não';
  return item.detalhes?.trim() ? `Sim: ${item.detalhes.trim()}` : 'Sim';
}

function Bloco({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <section aria-label={titulo}>
      <h4 className="border-b border-[var(--color-border-default)] pb-2 text-sm font-bold text-[var(--color-brand-deep)]">
        {titulo}
      </h4>
      <dl className="divide-y divide-[var(--color-border-default)]">{children}</dl>
    </section>
  );
}

function Linha({ rotulo, valor }: { rotulo: string; valor?: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2.5 text-xs/5">
      <dt className="font-semibold text-[var(--color-text-secondary)]">{rotulo}</dt>
      <dd className="min-w-0 break-words font-medium whitespace-pre-line text-[var(--color-text-primary)]">
        {valor?.trim() || NAO_INFORMADO}
      </dd>
    </div>
  );
}

/** Ficha de anamnese completa, em lista única e somente leitura. */
export function AnamneseDocument({ data }: { data: Partial<FichaAnamneseData> }) {
  const regioes = data.regioesFoco
    ?.map((id) => REGIOES_CORPO_OPCOES.find((opcao) => opcao.id === id)?.label ?? id)
    .join(', ');

  return (
    <div data-testid="anamnese-documento" className="space-y-6">
      <Bloco titulo="1. Motivo e queixa">
        <Linha rotulo="Objetivo da massagem" valor={data.objetivoPrincipal} />
        <Linha rotulo="Regiões foco" valor={regioes} />
        <Linha
          rotulo="Intensidade de dor (0-10)"
          valor={data.intensidadeDor === undefined ? undefined : `Nível ${data.intensidadeDor}/10`}
        />
        <Linha rotulo="Descrição da queixa" valor={data.descricaoQueixa} />
      </Bloco>

      <Bloco titulo="2. Histórico de saúde">
        {CONDICOES.map(([campo, rotulo]) => (
          <Linha key={campo} rotulo={rotulo} valor={descreverCondicao(data[campo])} />
        ))}
      </Bloco>

      <Bloco titulo="3. Preferências e hábitos">
        <Linha rotulo="Preferência de pressão" valor={PRESSAO[data.preferenciaPressao ?? '']} />
        <Linha
          rotulo="Experiência com massoterapia"
          valor={EXPERIENCIA[data.experienciaMassagem ?? '']}
        />
        <Linha rotulo="Atividade física" valor={ATIVIDADE[data.atividadeFisica ?? '']} />
        <Linha rotulo="Observações adicionais" valor={data.observacoesAdicionais} />
      </Bloco>

      <Bloco titulo="4. Consentimento">
        <Linha
          rotulo="Termo de consentimento"
          valor={data.consentimentoConfirmado ? 'Confirmado' : 'Não confirmado'}
        />
      </Bloco>
    </div>
  );
}
