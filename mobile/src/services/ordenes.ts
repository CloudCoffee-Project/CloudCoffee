// src/services/ordenes.ts
//
// Órdenes del cajero: listado ("Pedidos Entrantes", INT4-7), confirmación de
// entrega tras escanear el QR de retiro (INT4-8) y resolución de órdenes no
// retiradas con decisión ítem por ítem (INT4-12). Además, las acciones del
// cliente sobre una orden puntual de su compra: confirmar o cancelar (INT4-37,
// las dos últimas funciones del archivo). Todo el tráfico pasa por el httpClient
// del API Gateway (config/api.ts): el interceptor inyecta el token y los errores
// llegan normalizados como ApiError (toApiError).

import { ApiError, httpClient } from './httpClient';
import type { ApiProblem } from './httpClient';
import type {
  AccionNoRetirado,
  CodigoRetiro,
  Orden,
  PaginaOrdenes,
  QrRetiroBackend,
} from '../types/domain';
import { esCodigoRetiroValido } from '../types/domain';

// Ruta del dominio de órdenes dentro del gateway.
// El gateway sí rutea /v1/orders/** hacia order-service (StripPrefix=1), pero
// order-service todavía no expone el listado GET /orders: la petición responde
// 404 (o 401 sin token) y la pantalla muestra la degradación verificada, sin
// datos simulados. Cuando exista el controlador, esta ruta ya es la correcta.
export const ORDENES_ENDPOINT = '/v1/orders';

// El contrato limita `size` a 100 (y usa 20 por defecto). El cajero necesita la
// cola completa para filtrar por estado en pantalla, así que pide la página más
// grande y recorre las siguientes hasta `last`.
export const ORDENES_TAMANO_PAGINA = 100;

// Tope defensivo: si el backend devolviera una paginación inconsistente (por
// ejemplo `last` siempre en false), no dejamos la pantalla pidiendo páginas sin
// fin. Con 100 órdenes por página cubre 5.000 órdenes, muy por encima de la
// cola real de una cafetería.
const MAX_PAGINAS = 50;

async function fetchPaginaOrdenes(page: number, accessToken: string): Promise<PaginaOrdenes> {
  const response = await httpClient.get<PaginaOrdenes>(ORDENES_ENDPOINT, {
    params: { page, size: ORDENES_TAMANO_PAGINA },
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  return response.data;
}

// Listado de pedidos entrantes del cajero. Consume el contrato real
// (PaginaOrdenes): arma la cola completa recorriendo las páginas y devuelve solo
// el `content`. Los filtros de la pantalla trabajan sobre ese arreglo, con los
// estados del union EstadoOrden; si la ruta no responde, el error normalizado
// sube tal cual (la pantalla lo traduce a un mensaje claro).
export async function fetchPedidosEntrantes(accessToken: string): Promise<Orden[]> {
  const ordenes: Orden[] = [];

  for (let page = 0; page < MAX_PAGINAS; page += 1) {
    const pagina = await fetchPaginaOrdenes(page, accessToken);
    ordenes.push(...pagina.content);

    if (pagina.last || pagina.content.length === 0) {
      break;
    }
  }

  return ordenes;
}

// Error de dominio armado en el cliente cuando la petición ni siquiera debe
// salir (QR sin token) o cuando el backend no expone la ruta. Sigue siendo un
// ApiError con problem+json para que todas las pantallas usen el mismo
// normalizador; nunca se transforma en un éxito simulado.
function errorLocal(status: number, code: string, detail: string, instance: string): ApiError {
  const problem: ApiProblem = {
    type: 'about:blank',
    title: status === 400 ? 'Bad Request' : 'Not Found',
    status,
    detail,
    instance,
    timestamp: new Date().toISOString(),
    code,
  };
  return new ApiError(detail, status, problem);
}

// Genera un UUID v4 para Idempotency-Key (exigido por el backend). Se exporta
// para que la pantalla pueda reutilizar la MISMA clave en los reintentos de una
// intención: el contrato reproduce el éxito previo con la misma tupla.
export function crearClaveIdempotencia(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Marca una orden pagada como lista para retiro (INT2-54). Contrato real:
// POST /v1/orders/{ordenId}/listo sin cuerpo, con Idempotency-Key UUID. Solo el
// CAJERO asignado a la cafetería de la orden puede hacerlo; Order valida que la
// orden esté pagada, la asignación y la vigencia del retiro. Al confirmar,
// Order emite el evento que Notification publica en /topic/orden/{id}/estado,
// por lo que el cliente ve el cambio sin recargar.
export async function marcarOrdenListaParaRetiro(
  ordenId: string,
  accessToken: string,
  idempotencyKey: string = crearClaveIdempotencia()
): Promise<Orden> {
  if (!ordenId.trim()) {
    throw errorLocal(
      400,
      'SOLICITUD_INVALIDA',
      'No se pudo identificar la orden a marcar como lista.',
      `${ORDENES_ENDPOINT}/listo`
    );
  }

  const response = await httpClient.post<Orden>(`${ORDENES_ENDPOINT}/${ordenId}/listo`, undefined, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Idempotency-Key': idempotencyKey,
    },
  });

  return response.data;
}

// Marca una orden como entregada (INT4-8/INT4-103). Contrato real:
// POST /v1/orders/{ordenId}/entregar con {codigo} y Idempotency-Key UUID.
// El código es el token opaco que Order puso en el QR: no se inventa ni se
// rellena con el folio de la orden.
export async function marcarOrdenEntregada(
  ordenId: string,
  codigo: string,
  accessToken: string,
  idempotencyKey: string = crearClaveIdempotencia()
): Promise<Orden> {
  if (!ordenId.trim()) {
    throw errorLocal(
      400,
      'QR_INVALIDO',
      'El QR no identifica la orden que se quiere entregar.',
      `${ORDENES_ENDPOINT}/entregar`
    );
  }
  if (!esCodigoRetiroValido(codigo)) {
    throw errorLocal(
      400,
      'QR_INVALIDO',
      'El QR no contiene el código de retiro emitido por el backend.',
      `${ORDENES_ENDPOINT}/${ordenId}/entregar`
    );
  }

  const respuesta: CodigoRetiro = { codigo };
  const response = await httpClient.post<Orden>(
    `${ORDENES_ENDPOINT}/${ordenId}/entregar`,
    respuesta,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Idempotency-Key': idempotencyKey,
      },
    }
  );

  return response.data;
}

// Decisión de un ítem de una orden no retirada pendiente de revisión (INT4-12):
// 'reingresar' vuelve las unidades al stock, 'descartar' las da de baja. La
// acción siempre es un valor del union AccionNoRetirado (dominio), nunca un
// string plano definido en la pantalla.
export interface DecisionItemNoRetirado {
  ordenItemId: string;
  accion: AccionNoRetirado;
  cantidad?: number;
}

export type DecisionNoRetiradoBackend = 'REINGRESAR' | 'DESCARTAR';

export interface ItemDecisionNoRetiradoBackend {
  ordenItemId: string;
  decision: DecisionNoRetiradoBackend;
  cantidad: number;
}

export interface ResolverNoRetiradoRequest {
  items: ItemDecisionNoRetiradoBackend[];
}

export interface RevisionNoRetiradoItem {
  ordenItemId: string;
  ofertaId?: string;
  productoId?: string;
  decision: DecisionNoRetiradoBackend;
  cantidad: number;
  reingresado: boolean;
}

export interface RevisionNoRetiradoResponse {
  orden: Orden;
  revisadoPor?: string;
  revisadoAt?: string;
  items?: RevisionNoRetiradoItem[];
}

// POST /v1/orders/{ordenId}/no-retirado/revisar con { items: [{ ordenItemId,
// decision: 'REINGRESAR' | 'DESCARTAR', cantidad }] } e Idempotency-Key UUID
// (INT2-127 / INT4-12). Devuelve la Orden actualizada en estado
// 'no_retirado_final' (desempaquetada de RevisionNoRetiradoResponse.orden).
export async function resolverOrdenNoRetirada(
  ordenId: string,
  decisiones: DecisionItemNoRetirado[],
  accessToken: string,
  idempotencyKey: string = crearClaveIdempotencia()
): Promise<Orden> {
  if (!idempotencyKey.trim()) {
    throw errorLocal(
      400,
      'IDEMPOTENCY_KEY_INVALIDA',
      'Falta la clave de idempotencia para registrar la revisión.',
      `${ORDENES_ENDPOINT}/${ordenId}/no-retirado/revisar`
    );
  }

  const cantidadesPorItem = new Map<string, number>();
  const faltaCantidad = decisiones.some((d) => typeof d.cantidad !== 'number');
  if (faltaCantidad && typeof httpClient.get === 'function') {
    try {
      const ordenes = await fetchPedidosEntrantes(accessToken);
      const encontrada = ordenes.find((o) => o.ordenId === ordenId);
      for (const item of encontrada?.items ?? []) {
        if (item?.ordenItemId && typeof item.cantidad === 'number') {
          cantidadesPorItem.set(item.ordenItemId, item.cantidad);
        }
      }
    } catch {
      // Si falla la lectura previa, el POST enviará la cantidad provista o 1 y
      // dejará que el backend valide y responda con el error real.
    }
  }

  const payload: ResolverNoRetiradoRequest = {
    items: decisiones.map((d) => ({
      ordenItemId: d.ordenItemId,
      decision: d.accion === 'reingresar' ? 'REINGRESAR' : 'DESCARTAR',
      cantidad: d.cantidad ?? cantidadesPorItem.get(d.ordenItemId) ?? 1,
    })),
  };

  const response = await httpClient.post<RevisionNoRetiradoResponse | Orden>(
    `${ORDENES_ENDPOINT}/${ordenId}/no-retirado/revisar`,
    payload,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Idempotency-Key': idempotencyKey,
      },
    }
  );

  const data = response.data;
  if (data && typeof data === 'object' && 'orden' in data && data.orden) {
    return data.orden;
  }
  return data as Orden;
}

// INT4-37: confirmar o cancelar UNA orden puntual de la compra del cliente (las
// que agrupan una compra cuando el pedido es en varios puntos de retiro).
// A diferencia de las funciones del cajero de arriba, estas no reciben el token
// explícito: quien las llama es la pantalla de Mis Compras y el interceptor del
// httpClient ya inyecta el JWT del cliente (mismo patrón que compras.ts).
//   - POST /v1/orders/{ordenId}/confirmar → Orden
//   - POST /v1/orders/{ordenId}/cancelar  → Orden
// Requieren Idempotency-Key (UUID). Sin body: la acción se define por la ruta.
export async function confirmarOrden(ordenId: string): Promise<Orden> {
  const response = await httpClient.post<Orden>(
    `${ORDENES_ENDPOINT}/${ordenId}/confirmar`,
    undefined,
    {
      headers: {
        'Idempotency-Key': crearClaveIdempotencia(),
      },
    }
  );

  return response.data;
}

export async function cancelarOrden(ordenId: string): Promise<Orden> {
  const response = await httpClient.post<Orden>(
    `${ORDENES_ENDPOINT}/${ordenId}/cancelar`,
    undefined,
    {
      headers: {
        'Idempotency-Key': crearClaveIdempotencia(),
      },
    }
  );

  return response.data;
}

// --- INT4-128: estado base y QR real de una orden del cliente ----------------

/** GET /v1/orders/{ordenId}: estado actual de la orden (base del seguimiento). */
export async function obtenerOrden(ordenId: string): Promise<Orden> {
  const response = await httpClient.get<Orden>(`${ORDENES_ENDPOINT}/${ordenId}`);

  return response.data;
}

/**
 * GET /v1/orders/{ordenId}/qr: código opaco generado por Order. Solo responde
 * 200 con pago aprobado y orden 'listo_para_retiro'; cualquier otro estado
 * responde error. No se construye un QR local: si falla, la pantalla lo oculta.
 */
export async function obtenerQrRetiro(ordenId: string): Promise<QrRetiroBackend> {
  const response = await httpClient.get<QrRetiroBackend>(`${ORDENES_ENDPOINT}/${ordenId}/qr`);

  return response.data;
}
