import type { SpringPage } from './cafeteriaAdmin';
import { request } from './httpClient';

export interface InventoryOffer {
  id: string;
  productoNombre: string;
  stock: number;
  reservadas: number;
  activa: boolean;
  version: number;
}

export const adjustmentReasons = {
  REPOSICION: 'Reposición',
  MERMA: 'Merma',
  CORRECCION_INVENTARIO: 'Corrección de inventario',
  REINGRESO_NO_RETIRADO: 'Reingreso de pedido no retirado',
};

export type AdjustmentReason = keyof typeof adjustmentReasons;

function offersPath(cafeteriaId: string) {
  return `/v1/catalog/cafeterias/${encodeURIComponent(cafeteriaId)}/ofertas`;
}

export function readInventory(cafeteriaId: string, page: number, search: string, signal: AbortSignal) {
  const params = new URLSearchParams({ page: String(page), size: '20' });
  if (search) params.set('q', search);
  return request<SpringPage<InventoryOffer>>(`${offersPath(cafeteriaId)}?${params}`, { signal });
}

export function adjustInventory(
  cafeteriaId: string, offer: InventoryOffer, cantidad: number, motivo: AdjustmentReason,
  key: string, signal: AbortSignal,
) {
  return request(`${offersPath(cafeteriaId)}/${encodeURIComponent(offer.id)}/ajustes-stock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ cantidad, motivo, version: offer.version }),
    signal,
  });
}
