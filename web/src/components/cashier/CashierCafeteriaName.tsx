import { useEffect, useState } from 'react';
import { getCampus } from '../../services/catalog';

export function CashierCafeteriaName({ cafeteriaId }: { cafeteriaId: string }) {
  const [assignment, setAssignment] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    void Promise.resolve()
      .then(() => getCampus(controller.signal))
      .then((campuses) => {
        if (controller.signal.aborted) return;
        const cafeteria = campuses
          .flatMap((campus) => campus.cafeterias ?? [])
          .find(({ id }) => id === cafeteriaId);
        setAssignment(cafeteria ? { id: cafeteriaId, name: cafeteria.nombre } : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAssignment(null);
      });

    return () => controller.abort();
  }, [cafeteriaId]);

  return assignment?.id === cafeteriaId ? <p>Cafetería asignada: {assignment.name}</p> : null;
}
