import type { SpringPage } from './cafeteriaAdmin';
import { ApiRequestError, request } from './httpClient';

export interface AdminOffer {
  id: string;
  productoId: string;
  productoNombre: string;
  precio: number;
  stock: number;
  estado: 'AVAILABLE' | 'OUT_OF_STOCK' | 'INACTIVE' | string;
  activa: boolean;
  bajaAt: string | null;
  version: number;
  reservadas: number;
}

export interface AdminOfferCreateResponse {
  ofertaId: string;
  cafeteriaId: string;
  productoId: string;
  productoNombre: string;
  precio: number;
  stock: number;
  activa: boolean;
  bajaAt: string | null;
  version: number;
}

export interface ActiveOfferProduct {
  productoId: string;
  categoriaId: string;
  nombre: string;
  descripcion: string | null;
  imagenUrl: string | null;
  activo: boolean;
  version: number;
}

export function validateOfferPrice(rawPrice: string): string | null {
  const trimmed = rawPrice.trim();
  if (!trimmed) return 'El precio es obligatorio.';
  if (!/^\d+$/.test(trimmed)) return 'El precio debe ser un entero CLP sin decimales ni puntos.';
  const price = Number(trimmed);
  if (!Number.isSafeInteger(price) || price < 1 || price > 1_000_000) {
    return 'El precio debe estar entre $1 y $1.000.000 CLP.';
  }
  return null;
}

export function validateInitialStock(rawStock: string): string | null {
  if (!rawStock.trim()) return 'El stock inicial es obligatorio.';
  if (!/^\d+$/.test(rawStock.trim())) return 'El stock inicial debe ser un entero entre 0 y 100.000.';
  const stock = Number(rawStock);
  if (!Number.isSafeInteger(stock) || stock < 0 || stock > 100_000) {
    return 'El stock inicial debe ser un entero entre 0 y 100.000.';
  }
  return null;
}

export function formatOfferError(error: unknown): string {
  if (!(error instanceof ApiRequestError)) {
    return 'No fue posible completar la operación. Inténtalo nuevamente.';
  }
  if (error.status === 401 || error.status === 403) {
    return 'No tienes autorización vigente para administrar ofertas de esta cafetería.';
  }
  switch (error.code) {
    case 'PRODUCTO_INACTIVO':
      return 'El producto está inactivo. Selecciona otro producto activo.';
    case 'OFERTA_EXISTENTE':
      return 'Ya existe una oferta para este producto en tu cafetería.';
    case 'VERSION_CONFLICTO':
      return 'La oferta cambió mientras la editabas. Actualiza los datos y vuelve a intentarlo.';
    case 'OFERTA_NO_DISPONIBLE':
      return 'El precio cambió o la oferta dejó de estar disponible. Revisa el catálogo antes de continuar.';
    default:
      if (error.errors.length > 0) return error.errors.map((item) => item.message).join(' ');
      return error.detail || 'Ocurrió un error al procesar la oferta.';
  }
}

function offersPath(cafeteriaId: string) {
  return `/v1/catalog/cafeterias/${encodeURIComponent(cafeteriaId)}/ofertas`;
}

export function readOffers(cafeteriaId: string, page: number, search: string, signal: AbortSignal) {
  const params = new URLSearchParams({ page: String(page), size: '20' });
  if (search) params.set('q', search);
  return request<SpringPage<AdminOffer>>(`${offersPath(cafeteriaId)}?${params}`, { signal });
}

export function readActiveOfferProducts(cafeteriaId: string, signal: AbortSignal) {
  const params = new URLSearchParams({ page: '0', size: '100' });
  return request<SpringPage<ActiveOfferProduct>>(
    `/v1/catalog/cafeterias/${encodeURIComponent(cafeteriaId)}/productos-activos?${params}`,
    { signal },
  );
}

export function createOffer(cafeteriaId: string, productoId: string, precio: number, stockInicial: number, key: string) {
  return request<AdminOfferCreateResponse>(offersPath(cafeteriaId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ productoId, precio, stockInicial }),
  });
}

export function updateOfferPrice(cafeteriaId: string, ofertaId: string, precio: number, version: number) {
  return request<AdminOfferCreateResponse>(`${offersPath(cafeteriaId)}/${encodeURIComponent(ofertaId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ precio, version }),
  });
}

export function deactivateOffer(cafeteriaId: string, ofertaId: string) {
  return request<AdminOfferCreateResponse>(`${offersPath(cafeteriaId)}/${encodeURIComponent(ofertaId)}/baja`, {
    method: 'POST',
  });
}

export function reactivateOffer(cafeteriaId: string, ofertaId: string) {
  return request<AdminOfferCreateResponse>(`${offersPath(cafeteriaId)}/${encodeURIComponent(ofertaId)}/reactivar`, {
    method: 'POST',
  });
}
