import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { calculateServiceSinal } from '@/features/services/formatters';
import type { Service } from '@/features/services/types';
import { subscribeToCatalogServices } from '@/services/services-catalog-service';

/**
 * Controller da página de detalhes de serviço: carrega o serviço pela rota e calcula o resumo do sinal.
 */
export function useServiceDetailController() {
  const { serviceId } = useParams<{ serviceId: string }>();
  const navigate = useNavigate();
  const [firestoreServices, setFirestoreServices] = useState<readonly Service[] | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeToCatalogServices((updatedServices) => {
      setFirestoreServices(updatedServices);
    });

    return () => unsubscribe();
  }, []);

  const service = useMemo(
    () => (firestoreServices ?? []).find((item) => item.id === serviceId),
    [firestoreServices, serviceId],
  );

  const sinalSummary = useMemo(() => (service ? calculateServiceSinal(service) : null), [service]);

  const goBackToCatalog = () => navigate('/servicos');

  return {
    service,
    sinalSummary,
    goBackToCatalog,
  };
}
