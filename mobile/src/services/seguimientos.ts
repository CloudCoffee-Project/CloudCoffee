// src/services/seguimientos.ts
//
// Seguimientos de productos del cliente (INT4-45/53): lista los productos que
// el usuario autenticado sigue —para enterarse cuando vuelven a estar
// disponibles tras agotarse—, permite crearlos desde el detalle de producto y
// darlos de baja. El concepto es distinto del seguimiento en vivo de una orden
// (pantalla (cliente)/seguimientos.tsx, INT4-44).
//
// Contrato (doc del equipo, app móvil, JWT de cliente):
//   - GET    /v1/catalog/seguimientos            → lista los seguimientos.
//   - POST   /v1/catalog/seguimientos            → suscribe (creación, INT4-53).
//   - DELETE /v1/catalog/seguimientos/{id}       → elimina un seguimiento.
//
// El gateway ya enruta /v1/catalog/** (mismo prefijo que usan categorías y
// productos), así que la ruta de acá es la canónica. El catalog-service expone
// el controller de /seguimientos; si responde con problem+json, la pantalla
// muestra el error normalizado vía toApiError, igual que en ordenes.ts.
//
// El httpClient inyecta el JWT del cliente en cada petición (interceptor), así
// que estas funciones no reciben el token explícitamente (patrón de auth.ts).

import { httpClient } from './httpClient';
import type { Seguimiento } from '../types/domain';

// Ruta del dominio de seguimientos dentro del gateway.
// El GET real del contrato acepta page y size; hoy la pantalla lista todo en
// una sola petición, así que el listado no los envía todavía.
export const SEGUIMIENTOS_ENDPOINT = '/v1/catalog/seguimientos';

/**
 * Llama a POST /v1/catalog/seguimientos para seguir un producto.
 * Con cafeteriaId el seguimiento es puntual de esa cafetería; sin él (o null),
 * general para cualquier cafetería del campus. Repetir el alta no duplica: el
 * backend devuelve el seguimiento existente con 200.
 */
export async function crearSeguimiento(
  productoId: string,
  cafeteriaId?: string | null
): Promise<Seguimiento> {
  const response = await httpClient.post<Seguimiento>(SEGUIMIENTOS_ENDPOINT, {
    productoId,
    cafeteriaId: cafeteriaId ?? null,
  });

  return response.data;
}

/** Llama a GET /v1/catalog/seguimientos y devuelve los seguimientos del cliente. */
export async function listarSeguimientos(): Promise<Seguimiento[]> {
  const response = await httpClient.get<Seguimiento[]>(SEGUIMIENTOS_ENDPOINT);

  return response.data;
}

/** Llama a DELETE /v1/catalog/seguimientos/{id} y deja de seguir el producto. */
export async function eliminarSeguimiento(id: string): Promise<void> {
  await httpClient.delete(`${SEGUIMIENTOS_ENDPOINT}/${id}`);
}
