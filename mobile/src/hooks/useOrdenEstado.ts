// src/hooks/useOrdenEstado.ts
import { useEffect, useState } from 'react';

import { subscribeToTopic, topicOrdenEstado } from '../services/websocket';
import { esEstadoOrden } from '../types/domain';
import type { EstadoOrden, OrdenEstadoEvento } from '../types/domain';

interface EstadoOrdenEnVivo {
  ordenId: string;
  estado: EstadoOrden;
}

// Se suscribe al estado en tiempo real de una orden y lo devuelve.
// Mientras no llega ningún evento, devuelve null (el consumidor muestra
// el estado base de la Orden recibida por HTTP). Si cambia `ordenId`,
// el estado anterior no se aplica a la nueva orden hasta recibir un evento.
export function useOrdenEstado(ordenId: string): EstadoOrden | null {
  const [estado, setEstado] = useState<EstadoOrdenEnVivo | null>(null);

  useEffect(() => {
    if (!ordenId) return;

    const unsubscribe = subscribeToTopic(topicOrdenEstado(ordenId), (message) => {
      try {
        const evento = JSON.parse(message.body) as OrdenEstadoEvento;
        const estadoEvento = evento?.payload?.estado;
        if (!esEstadoOrden(estadoEvento)) return;
        setEstado({ ordenId, estado: estadoEvento });
      } catch {
        // Mensaje malformado o sin envelope: se ignora y se espera el siguiente.
      }
    });

    return unsubscribe;
  }, [ordenId]);

  return estado?.ordenId === ordenId ? estado.estado : null;
}
