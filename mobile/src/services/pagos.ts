// src/services/pagos.ts
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import type { AxiosError } from 'axios';

import { generarIdempotencyKey } from './intencionPago';
import { httpClient, toApiError, type ApiProblem } from './httpClient';
import { ESCENARIO_PAGO_SIMULADO, PAGO_SIMULADO } from '../config/pago';
import type { Orden, Pago } from '../types/domain';

export { generarIdempotencyKey };

// PAYMENT_MOBILE_RETURN_URL en Kubero debe ser esta URL base HTTPS, sin query.
// Payment-service agrega ?compraId=...&resultado=exito|pendiente|fallo.
export const RETORNO_PAGO_MOVIL = 'https://cloudcoffee.inf.uct.cl/pago/retorno';

export interface ItemCarrito {
  ofertaId: string;
  cantidad: number;
}

// Datos de entrega recopilados por checkout. El contrato actual de POST /v1/compras
// solo acepta { items }; se mantienen por compatibilidad de firma.
export interface DatosEntregaCompra {
  nombre: string;
  correo: string;
  telefono: string;
  direccion?: string;
  metodoEntrega: 'retiro' | 'envio';
}

export type EstadoCompraCreada = 'pendiente_pago' | 'revision_requerida';
export const ESTADO_COMPRA_REVISION_REQUERIDA: EstadoCompraCreada = 'revision_requerida';

export interface CompraCreada {
  compraId: string;
  estado: EstadoCompraCreada;
  initPoint?: string;
  montoTotal: number;
  ordenes?: Orden[];
  pago?: Pago | null;
}

export async function crearCompra(
  items: ItemCarrito[],
  accessToken: string,
  _datosEntrega?: DatosEntregaCompra
): Promise<CompraCreada> {
  const response = await httpClient.post<CompraCreada>(
    '/v1/compras',
    { items },
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Idempotency-Key': generarIdempotencyKey(),
      },
    }
  );

  return response.data;
}

// --- Checkout Pro (pago real) ------------------------------------------------

const PAGOS_ENDPOINT = '/v1/compras';
export type CanalRetornoPago = 'web' | 'mobile';

/**
 * POST /v1/compras/{compraId}/pago.
 * Requiere Idempotency-Key UUID. Misma clave + mismo cuerpo reproduce respuesta;
 * otra clave con pago ya iniciado responde 409 PAGO_YA_INICIADO.
 *
 * Con EXPO_PUBLIC_PAYMENT_MODE=simulado se usa el contrato del pago simulado de
 * Order ({ escenario }); en cualquier otro caso, Checkout Pro de Mercado Pago
 * ({ canalRetorno: 'mobile' }).
 */
export async function iniciarPago(
  compraId: string,
  idempotencyKey: string = generarIdempotencyKey()
): Promise<Pago> {
  const cuerpo = PAGO_SIMULADO
    ? { escenario: ESCENARIO_PAGO_SIMULADO }
    : { canalRetorno: 'mobile' as CanalRetornoPago };

  const response = await httpClient.post<Pago>(`${PAGOS_ENDPOINT}/${compraId}/pago`, cuerpo, {
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
  });

  return response.data;
}

/** GET /v1/compras/{compraId}/pago: estado real del pago. */
export async function consultarPago(compraId: string): Promise<Pago> {
  const response = await httpClient.get<Pago>(`${PAGOS_ENDPOINT}/${compraId}/pago`);
  return response.data;
}

export type ResultadoCheckout =
  { tipo: 'retorno_recibido'; url: string } | { tipo: 'cerrado_sin_confirmar' };

export async function abrirCheckoutMercadoPago(initPoint: string): Promise<ResultadoCheckout> {
  console.warn('[Pagos] Abriendo Checkout Pro:', initPoint);

  const result = await WebBrowser.openAuthSessionAsync(initPoint, RETORNO_PAGO_MOVIL, {
    preferUniversalLinks: true,
  });

  if (result.type === 'success' && 'url' in result) {
    return { tipo: 'retorno_recibido', url: result.url };
  }

  console.warn('[Pagos] Usuario cerró el navegador sin confirmar');
  return { tipo: 'cerrado_sin_confirmar' };
}

// --- Parseo del retorno (solo señal visual) ----------------------------------

export type EstadoPagoVisual = 'exitoso' | 'rechazado' | 'pendiente' | 'desconocido';

export interface RetornoPagoParseado {
  estado: EstadoPagoVisual;
  paymentId?: string;
  compraId?: string;
  preferenceId?: string;
  merchantOrderId?: string;
}

function normalizarResultado(valor: string | null | undefined): EstadoPagoVisual {
  switch (valor) {
    case 'exito':
    case 'approved':
      return 'exitoso';
    case 'fallo':
    case 'rejected':
      return 'rechazado';
    case 'pendiente':
    case 'pending':
    case 'in_process':
      return 'pendiente';
    default:
      return 'desconocido';
  }
}

/**
 * Parsea la URL de retorno. La confirmación real del pago siempre se consulta
 * al backend; este estado es solo una señal visual.
 */
export function parsearRetornoPago(url: string): RetornoPagoParseado {
  const { queryParams } = Linking.parse(url);

  const resultadoCrudo =
    (queryParams?.resultado as string | undefined) ??
    (queryParams?.status as string | undefined) ??
    (queryParams?.collection_status as string | undefined);

  return {
    estado: normalizarResultado(resultadoCrudo),
    paymentId:
      (queryParams?.payment_id as string | undefined) ??
      (queryParams?.collection_id as string | undefined),
    compraId:
      (queryParams?.compraId as string | undefined) ??
      (queryParams?.external_reference as string | undefined),
    preferenceId: queryParams?.preference_id as string | undefined,
    merchantOrderId: queryParams?.merchant_order_id as string | undefined,
  };
}

// Errores de pago legibles para UI. El backend suele mandar detail en español.
const MENSAJES_ERROR_PAGO: Record<string, string> = {
  PAGO_EN_CONCILIACION:
    'El pago todavía se está conciliando. Vuelve a intentarlo en unos segundos; no se cobró de nuevo.',
  PROVEEDOR_NO_DISPONIBLE:
    'El proveedor de pagos no está disponible en este momento. Inténtalo de nuevo más tarde.',
  PAGO_YA_INICIADO: 'Esta compra ya tiene un pago iniciado. Consultaremos su estado real.',
  IDEMPOTENCY_CONFLICT:
    'La misma solicitud se envió con datos distintos. No se realizó ningún cobro; vuelve a intentarlo.',
  IDEMPOTENCY_KEY_INVALIDA: 'No pudimos iniciar el pago de forma segura. Vuelve a intentarlo.',
  REVISION_REQUERIDA:
    'Tu compra necesita revisión antes de poder pagarse. La verás en Mis compras cuando esté lista.',
  RESERVA_VENCIDA: 'El plazo de esta compra terminó. Crea una compra nueva para continuar.',
  SOLICITUD_INVALIDA: 'No pudimos enviar la solicitud de pago. Vuelve a intentarlo.',
  ESTADO_INVALIDO: 'La compra ya no está disponible para iniciar un pago.',
};

export function mensajeErrorPago(error: unknown): string {
  const apiError = toApiError(error as AxiosError<ApiProblem>);
  const code = apiError.problem?.code;
  if (code && MENSAJES_ERROR_PAGO[code]) {
    return MENSAJES_ERROR_PAGO[code];
  }
  const detail = apiError.problem?.detail?.trim();
  // Spring responde 400 "Failed to read request" cuando el cuerpo no calza con
  // el contrato del pago. Suele ocurrir si la app y el backend usan modos
  // distintos (Mercado Pago vs. simulado); el texto crudo no le dice nada al
  // usuario.
  if (apiError.status === 400 && detail && /failed to read request/i.test(detail)) {
    return 'No pudimos iniciar el pago: la app y el servidor no usan el mismo modo de pago. Revisa la configuración e inténtalo de nuevo.';
  }
  if (detail) return detail;
  return apiError.message || 'No pudimos procesar el pago. Inténtalo de nuevo.';
}

export function esPagoPendiente(pago: Pago | null | undefined): boolean {
  return pago?.estado === 'pendiente' || pago?.estado === 'requiere_conciliacion';
}
