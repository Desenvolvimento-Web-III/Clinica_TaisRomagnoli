import { subscribeToServicesFromFirestore } from '@/features/services/service-firestore-repository';
import type { Service } from '@/features/services/types';

/**
 * Inscreve um observador na coleção de serviços do catálogo via repositório Firestore.
 */
export function subscribeToCatalogServices(
  onUpdate: (services: readonly Service[]) => void,
): () => void {
  return subscribeToServicesFromFirestore(onUpdate);
}
