import { collection, doc, getDocs, onSnapshot, setDoc, type Firestore } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import type { Service } from './types';

// Imagens locais do projeto para cada serviço
import aromatherapyImage from '@/assets/services/aromaterapia.jpg';
import auriculotherapyImage from '@/assets/services/auriculoterapia.jpg';
import capillaryMassageImage from '@/assets/services/massagem-capilar.jpg';
import chromotherapyImage from '@/assets/services/cromoterapia.jpg';
import facialMassageImage from '@/assets/services/massagem-facial.jpg';
import footRelaxingImage from '@/assets/services/relaxante-pes.jpg';
import hotStonesImage from '@/assets/services/pedras-quentes.jpg';
import lymphaticDrainageImage from '@/assets/services/drenagem-linfatica.jpg';
import myofascialReleaseImage from '@/assets/services/liberacao-miofascial.jpg';
import reikiImage from '@/assets/services/reiki.jpg';
import relaxingMassageImage from '@/assets/services/massagem-relaxante.jpg';
import reflexologyImage from '@/assets/services/reflexologia-podal.jpg';
import shiatsuImage from '@/assets/services/shiatsu.jpg';
import spaFeetHandsImage from '@/assets/services/spa-pes-maos.jpg';
import sportsMassageImage from '@/assets/services/massagem-desportiva.jpg';
import therapeuticMassageImage from '@/assets/services/massagem-terapeutica.jpg';
import ultrasoundTherapyImage from '@/assets/services/terapia-ultrassom.jpg';
import cuppingTherapyImage from '@/assets/services/ventosaterapia.jpg';

/**
 * Mapeamento de imagens locais do projeto por identificador, slug ou palavras-chave de serviço.
 */
export const localServiceImages: Record<string, string> = {
  // Spa dos pés e mãos
  '4rnoliy2iv9mlg0x9qau': spaFeetHandsImage,
  'spa-dos-pes-e-maos': spaFeetHandsImage,
  'spa-pes-maos': spaFeetHandsImage,
  spa: spaFeetHandsImage,

  // Cromoterapia
  '8ss6vois9ggjstimwonmy': chromotherapyImage,
  cromoterapia: chromotherapyImage,

  // Reiki
  dhncthnoudukjr5apqkt: reikiImage,
  reiki: reikiImage,

  // Massagem com Pedras Quentes
  hrnepjdulzmfxrr86anz: hotStonesImage,
  'massagem-com-pedras-quentes': hotStonesImage,
  'massagem-pedras-quentes': hotStonesImage,
  'pedras-quentes': hotStonesImage,
  pedras: hotStonesImage,

  // Reflexologia Podal
  mjdlieayuozyofbinddb4: reflexologyImage,
  'reflexologia-podal': reflexologyImage,
  reflexologia: reflexologyImage,

  // Massagem Desportiva
  mwabnoa0c3cczjlm1phz: sportsMassageImage,
  'massagem-desportiva': sportsMassageImage,
  desportiva: sportsMassageImage,

  // Massagem Terapêutica
  p8peevsrpyydkdnnssbbi: therapeuticMassageImage,
  'massagem-terapeutica': therapeuticMassageImage,
  terapeutica: therapeuticMassageImage,

  // Shiatsu
  skqdnchkm13l8xh5yrxh: shiatsuImage,
  shiatsu: shiatsuImage,

  // Auriculoterapia
  shak1fpslrbrzyi6zumn: auriculotherapyImage,
  auriculoterapia: auriculotherapyImage,
  auriculo: auriculotherapyImage,

  // Massagem Facial
  tp99tycdzkbinco4hvim: facialMassageImage,
  'massagem-facial': facialMassageImage,
  facial: facialMassageImage,

  // Ventosaterapia
  vzozykrj61jspvnl3ghz: cuppingTherapyImage,
  ventosaterapia: cuppingTherapyImage,
  ventosa: cuppingTherapyImage,

  // Relaxante para os Pés
  a20qznvpd0owhrhb28lm: footRelaxingImage,
  'relaxante-para-os-pes': footRelaxingImage,
  'relaxante-pes': footRelaxingImage,

  // Massagem Capilar
  grm6q94hqaadmjrfch3o: capillaryMassageImage,
  'massagem-capilar': capillaryMassageImage,
  capilar: capillaryMassageImage,

  // Terapia de Ultrassom
  qypezv0uxzpyhyoqebop: ultrasoundTherapyImage,
  'terapia-de-ultrassom': ultrasoundTherapyImage,
  'terapia-ultrassom': ultrasoundTherapyImage,
  ultrassom: ultrasoundTherapyImage,

  // Massagem Aromática / Aromaterapia
  sxlhpybpc5iipnjrchv5: aromatherapyImage,
  'massagem-aromatica': aromatherapyImage,
  aromaterapia: aromatherapyImage,
  aromatica: aromatherapyImage,
  aroma: aromatherapyImage,

  // Massagem Relaxante
  weergte1bhk0sl6tqgm: relaxingMassageImage,
  'massagem-relaxante': relaxingMassageImage,
  relaxante: relaxingMassageImage,

  // Drenagem Linfática
  'drenagem-linfatica': lymphaticDrainageImage,
  drenagem: lymphaticDrainageImage,

  // Liberação Miofascial
  'liberacao-miofascial': myofascialReleaseImage,
  liberacao: myofascialReleaseImage,
  miofascial: myofascialReleaseImage,
};

/**
 * Retorna a imagem local correspondente ao serviço ou uma imagem padrão da clínica.
 */
export function resolveLocalServiceImage(serviceId: string, serviceName: string): string {
  const normalizedId = serviceId.toLowerCase().trim();
  const normalizedName = serviceName
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  if (localServiceImages[normalizedId]) {
    return localServiceImages[normalizedId];
  }

  if (localServiceImages[normalizedName]) {
    return localServiceImages[normalizedName];
  }

  for (const [key, image] of Object.entries(localServiceImages)) {
    if (normalizedName.includes(key) || normalizedId.includes(key)) {
      return image;
    }
  }

  return '';
}

export interface FirestoreServiceData {
  name?: string;
  nome?: string;
  nome_servico?: string;
  description?: string;
  descricao?: string;
  durationMinutes?: number | string;
  duracaoMinutos?: number | string;
  duracao?: number | string;
  priceInCents?: number | string;
  preco?: number | string;
  precoCentavos?: number | string;
  sinal?: number | string;
  sinalCentavos?: number | string;
  sinalInCents?: number | string;
  sinalPercentual?: number | string;
  categoria?: string;
  category?: string;
  active?: boolean;
  ativo?: boolean;
  imageAlt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  exigeLiberacaoMedica?: boolean;
}

/** Compatibilidade temporária com consumidores legados; não injeta serviços no catálogo real. */
export function mergeServicesWithDefaultCatalog(
  firestoreServices: readonly Service[],
  baseCatalog: readonly Service[] = [],
): Service[] {
  const firestoreById = new Map(
    firestoreServices.map((service) => [service.id.toLowerCase(), service]),
  );
  return [
    ...baseCatalog.map((service) => firestoreById.get(service.id.toLowerCase()) ?? service),
    ...firestoreServices.filter(
      (service) => !baseCatalog.some((base) => base.id.toLowerCase() === service.id.toLowerCase()),
    ),
  ];
}

/**
 * Mapeia o documento do Firestore para a entidade Service com a imagem do projeto local.
 */
export function mapFirestoreDocToService(id: string, data: FirestoreServiceData): Service {
  const name = data.nome_servico || data.nome || data.name || id;
  const description = data.descricao || data.description || '';
  const rawDuration = data.duracaoMinutos ?? data.durationMinutes ?? data.duracao;
  const parsedDuration = Number(rawDuration);
  if (
    rawDuration === undefined ||
    rawDuration === null ||
    !Number.isFinite(parsedDuration) ||
    parsedDuration <= 0
  ) {
    throw new Error(`O serviço ${id} não possui uma duração válida no Firestore.`);
  }
  const durationMinutes = parsedDuration;

  let priceInCents: number;
  if (data.priceInCents !== undefined && data.priceInCents !== null) {
    priceInCents = Number(data.priceInCents);
  } else if (data.precoCentavos !== undefined && data.precoCentavos !== null) {
    priceInCents = Number(data.precoCentavos);
  } else if (data.preco !== undefined && data.preco !== null) {
    const parsed = Number(data.preco);
    priceInCents = Number.isNaN(parsed) ? Number.NaN : Math.round(parsed * 100);
  } else {
    priceInCents = Number.NaN;
  }
  if (!Number.isFinite(priceInCents) || priceInCents < 0) {
    throw new Error(`O serviço ${id} não possui um preço válido no Firestore.`);
  }

  let sinalPercentual: number | undefined =
    data.sinalPercentual !== undefined && data.sinalPercentual !== null
      ? Number(data.sinalPercentual)
      : undefined;

  let sinalInCents: number | undefined =
    data.sinalInCents !== undefined && data.sinalInCents !== null
      ? Number(data.sinalInCents)
      : data.sinalCentavos !== undefined && data.sinalCentavos !== null
        ? Number(data.sinalCentavos)
        : data.sinal !== undefined && data.sinal !== null
          ? Math.round(Number(data.sinal) * 100)
          : undefined;

  if (sinalInCents === undefined && sinalPercentual !== undefined) {
    sinalInCents = Math.round(priceInCents * (sinalPercentual / 100));
  } else if (sinalInCents === undefined) {
    sinalPercentual = 30;
    sinalInCents = Math.round(priceInCents * 0.3);
  } else if (sinalPercentual === undefined && priceInCents > 0) {
    sinalPercentual = Math.min(100, Math.round((sinalInCents / priceInCents) * 100));
  }

  const category = data.categoria || data.category || '';

  const active =
    data.active !== undefined
      ? Boolean(data.active)
      : data.ativo !== undefined
        ? Boolean(data.ativo)
        : true;

  const imageSrc = resolveLocalServiceImage(id, name);
  const imageAlt = data.imageAlt || `Sessão de ${name}`;

  return {
    id,
    name,
    description,
    durationMinutes,
    priceInCents,
    sinalPercentual,
    sinalInCents,
    category,
    imageSrc,
    imageAlt,
    active,
    exigeLiberacaoMedica: data.exigeLiberacaoMedica === true,
  };
}

/**
 * Consulta os serviços no Firestore e resolve suas imagens da pasta local do projeto.
 */
export async function fetchServicesFromFirestore(
  customDb: Firestore | null = db,
  onlyActive: boolean = true,
): Promise<Service[]> {
  if (!customDb) {
    return [];
  }

  try {
    const snapshot = await getDocs(collection(customDb, 'servicos'));

    if (snapshot.empty) {
      return [];
    }

    const mapped = snapshot.docs.map((doc) =>
      mapFirestoreDocToService(doc.id, doc.data() as FirestoreServiceData),
    );

    return onlyActive ? mapped.filter((service) => service.active) : mapped;
  } catch {
    throw new Error('Não foi possível carregar os serviços do Firebase.');
  }
}

/**
 * Escuta em tempo real as atualizações de serviços do Firestore.
 */
export function subscribeToServicesFromFirestore(
  onUpdate: (services: Service[]) => void,
  customDb: Firestore | null = db,
  onlyActive: boolean = true,
): () => void {
  if (!customDb) {
    onUpdate([]);
    return () => {};
  }

  try {
    const colRef = collection(customDb, 'servicos');
    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        if (snapshot.empty) {
          onUpdate([]);
          return;
        }

        const mapped = snapshot.docs.map((doc) =>
          mapFirestoreDocToService(doc.id, doc.data() as FirestoreServiceData),
        );

        onUpdate(onlyActive ? mapped.filter((service) => service.active) : mapped);
      },
      () => onUpdate([]),
    );

    return unsubscribe;
  } catch {
    onUpdate([]);
    return () => {};
  }
}

export interface UpsertServiceInput {
  id?: string;
  nome: string;
  duracaoMinutos: number;
  preco: number;
  sinal?: number;
  sinalPercentual?: number;
  descricao: string;
  ativo?: boolean;
  categoria?: string;
  exigeLiberacaoMedica?: boolean;
}

/**
 * Gera um identificador simples seguro para o documento a partir do nome do serviço.
 */
function slugifyService(nome: string): string {
  return (
    nome
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'servico'
  );
}

/**
 * Salva ou atualiza um serviço no Firestore.
 */
export async function saveServiceToFirestore(
  input: UpsertServiceInput,
  customDb: Firestore | null = db,
): Promise<Service> {
  const serviceId =
    input.id && input.id.trim().length > 0
      ? input.id.trim()
      : `${slugifyService(input.nome)}-${Date.now().toString(36)}`;

  const precoCentavos = Math.round(input.preco * 100);
  const sinalPercentual =
    input.sinalPercentual !== undefined
      ? input.sinalPercentual
      : input.sinal !== undefined && input.preco > 0
        ? Math.round((input.sinal / input.preco) * 100)
        : 30;

  const sinalCentavos =
    input.sinal !== undefined
      ? Math.round(input.sinal * 100)
      : Math.round(precoCentavos * (sinalPercentual / 100));

  const firestoreData: FirestoreServiceData = {
    nome: input.nome,
    name: input.nome,
    descricao: input.descricao,
    description: input.descricao,
    duracao: input.duracaoMinutos,
    duracaoMinutos: input.duracaoMinutos,
    durationMinutes: input.duracaoMinutos,
    preco: input.preco,
    precoCentavos,
    priceInCents: precoCentavos,
    sinal: input.sinal !== undefined ? input.sinal : sinalCentavos / 100,
    sinalCentavos,
    sinalInCents: sinalCentavos,
    sinalPercentual,
    ativo: input.ativo !== undefined ? input.ativo : true,
    active: input.ativo !== undefined ? input.ativo : true,
    categoria: input.categoria || 'Corporal',
    exigeLiberacaoMedica: input.exigeLiberacaoMedica === true,
    updatedAt: new Date().toISOString(),
  };

  if (!customDb) {
    throw new Error('Firebase não está configurado para salvar serviços.');
  }

  const docRef = doc(customDb, 'servicos', serviceId);
  await setDoc(docRef, firestoreData, { merge: true });

  return mapFirestoreDocToService(serviceId, firestoreData);
}

/**
 * Alterna rapidamente o status ativo/inativo de um serviço.
 */
export async function toggleServiceStatus(
  service: Service,
  customDb: Firestore | null = db,
): Promise<Service> {
  const newActive = !service.active;
  return saveServiceToFirestore(
    {
      id: service.id,
      nome: service.name,
      descricao: service.description,
      duracaoMinutos: service.durationMinutes,
      preco: service.priceInCents / 100,
      sinal: (service.sinalInCents ?? Math.round(service.priceInCents * 0.3)) / 100,
      sinalPercentual: service.sinalPercentual ?? 30,
      ativo: newActive,
      categoria: service.category || 'Corporal',
      exigeLiberacaoMedica: service.exigeLiberacaoMedica === true,
    },
    customDb,
  );
}
