import { useEffect, useState } from 'react';
import { getActiveServices } from '@/features/services/catalog';
import type { Service } from '@/features/services/types';
import { subscribeToCatalogServices } from '@/services/services-catalog-service';

/**
 * Controller da página de catálogo de serviços: gerencia busca, assinatura do catálogo e modal de detalhes.
 */
export function useServiceCatalogController(initialServices?: readonly Service[]) {
  const [firestoreServices, setFirestoreServices] = useState<readonly Service[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedServiceForDetails, setSelectedServiceForDetails] = useState<Service | null>(null);

  useEffect(() => {
    if (initialServices) return;

    const unsubscribe = subscribeToCatalogServices((updatedServices) => {
      setFirestoreServices(updatedServices);
    });

    return () => unsubscribe();
  }, [initialServices]);

  const currentServices = initialServices ?? firestoreServices ?? [];
  const activeServices = getActiveServices(currentServices);

  const filteredServices = activeServices.filter((service) => {
    if (!searchQuery.trim()) return true;
    const query = searchQuery.toLowerCase().trim();
    return (
      service.name.toLowerCase().includes(query) ||
      service.description.toLowerCase().includes(query)
    );
  });

  const clearSearch = () => setSearchQuery('');
  const openServiceDetails = (service: Service) => setSelectedServiceForDetails(service);
  const closeServiceDetails = () => setSelectedServiceForDetails(null);

  return {
    searchQuery,
    setSearchQuery,
    clearSearch,
    activeServices,
    filteredServices,
    selectedServiceForDetails,
    openServiceDetails,
    closeServiceDetails,
  };
}
