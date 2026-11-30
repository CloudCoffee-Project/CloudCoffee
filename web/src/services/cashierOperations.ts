import { ApiRequestError, request } from './httpClient';
import type { CashierOrder } from './cashierOrders';
import { normalizeOpaquePickupCode } from './pickupValidation';

export interface CashierOrderMutationResult {
  order: CashierOrder;
  replayed: boolean;
  idempotencyKey: string;
}

export interface OrderActionIntent {
  idempotencyKey: string;
  payloadDigest: string;
}

export type CashierOperationErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'already_used'
  | 'expired'
  | 'invalid_state'
  | 'idempotency_conflict'
  | 'invalid_code'
  | 'invalid_request'
  | 'network_or_server';

export interface ClassifiedCashierOperationError {
  kind: CashierOperationErrorKind;
  code: string | null;
  status: number | null;
  message: string;
  shouldInvalidateSession: boolean;
  shouldRefreshOrders: boolean;
  shouldResetDeliveryIntent: boolean;
  shouldClearValidation: boolean;
  retryableSameKey: boolean;
}

export interface OrderMutationOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Reutiliza la misma Idempotency-Key mientras la intención y el payload sigan siendo idénticos.
 */
export function resolveOrderActionIntent(
  current: OrderActionIntent | null | undefined,
  payloadDigest: string,
): OrderActionIntent {
  if (current && current.idempotencyKey && current.payloadDigest === payloadDigest) {
    return current;
  }

  return {
    idempotencyKey: generateIdempotencyKey(),
    payloadDigest,
  };
}

function normalizeOrderId(ordenId: string): string {
  const trimmed = ordenId.trim();
  if (!trimmed) {
    throw new ApiRequestError(
      400,
      'Solicitud inválida',
      'El identificador de la orden es obligatorio.',
      null,
      null,
      [],
      'SOLICITUD_INVALIDA',
    );
  }
  return trimmed;
}

export function isServerCashierOrder(value: unknown): value is CashierOrder {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.ordenId === 'string' &&
    candidate.ordenId.trim().length > 0 &&
    typeof candidate.codigoOrden === 'string' &&
    typeof candidate.cafeteriaId === 'string' &&
    typeof candidate.estado === 'string' &&
    typeof candidate.montoTotal === 'number' &&
    Number.isFinite(candidate.montoTotal) &&
    Array.isArray(candidate.items)
  );
}

interface ResponseLike {
  status?: number;
  headers?: { get?: (name: string) => string | null };
  json: () => Promise<unknown>;
}

function isResponseLike(value: unknown): value is ResponseLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'json' in value &&
    typeof (value as ResponseLike).json === 'function'
  );
}

export async function parseOrderMutationResponse(
  raw: unknown,
): Promise<{ order: CashierOrder; replayed: boolean }> {
  let payload: unknown = raw;
  let replayed = false;
  let responseStatus: number | null = null;

  if (raw instanceof Response || isResponseLike(raw)) {
    responseStatus = typeof raw.status === 'number' ? raw.status : null;
    if (raw.headers && typeof raw.headers.get === 'function') {
      const replayHeader = raw.headers.get('Idempotency-Replayed');
      replayed = replayHeader?.trim().toLowerCase() === 'true';
    }

    try {
      payload = await raw.json();
    } catch {
      throw new ApiRequestError(
        responseStatus,
        'Respuesta inválida',
        'El servidor devolvió una respuesta ilegible al actualizar la orden.',
      );
    }
  }

  if (!isServerCashierOrder(payload)) {
    throw new ApiRequestError(
      responseStatus,
      'Respuesta inválida',
      'La respuesta del servidor no contiene una orden válida.',
    );
  }

  return { order: payload, replayed };
}

async function executeOrderMutation(params: {
  path: string;
  idempotencyKey: string;
  signal?: AbortSignal;
  body?: string;
  contentType?: string;
}): Promise<CashierOrderMutationResult> {
  const headers: Record<string, string> = {
    'Idempotency-Key': params.idempotencyKey,
  };

  if (params.contentType) {
    headers['Content-Type'] = params.contentType;
  }

  const rawResponse = await request<unknown>(params.path, {
    method: 'POST',
    headers,
    ...(params.body !== undefined ? { body: params.body } : {}),
    signal: params.signal,
    responseType: 'response',
  });

  const parsed = await parseOrderMutationResponse(rawResponse);
  return {
    order: parsed.order,
    replayed: parsed.replayed,
    idempotencyKey: params.idempotencyKey,
  };
}

/**
 * Marca una orden pagada como lista para retiro usando POST sin cuerpo JSON y con Idempotency-Key.
 */
export async function markOrderReady(
  ordenId: string,
  options: OrderMutationOptions = {},
): Promise<CashierOrderMutationResult> {
  const normalizedOrderId = normalizeOrderId(ordenId);
  const intent = resolveOrderActionIntent(
    options.idempotencyKey
      ? { idempotencyKey: options.idempotencyKey, payloadDigest: `ready:${normalizedOrderId}` }
      : null,
    `ready:${normalizedOrderId}`,
  );

  return executeOrderMutation({
    path: `/v1/orders/${encodeURIComponent(normalizedOrderId)}/listo`,
    idempotencyKey: intent.idempotencyKey,
    signal: options.signal,
  });
}

/**
 * Confirma la entrega física de una orden lista enviando el token opaco validado y una Idempotency-Key estable.
 */
export async function confirmOrderDelivery(
  ordenId: string,
  rawCode: string,
  options: OrderMutationOptions = {},
): Promise<CashierOrderMutationResult> {
  const normalizedOrderId = normalizeOrderId(ordenId);
  const normalizedCode = normalizeOpaquePickupCode(rawCode);

  if (!normalizedCode) {
    throw new ApiRequestError(
      400,
      'Código requerido',
      'Ingresa o escanea un código de retiro válido antes de confirmar la entrega.',
      null,
      null,
      [],
      'QR_INVALIDO',
    );
  }

  const payloadDigest = `deliver:${normalizedOrderId}:${normalizedCode}`;
  const intent = resolveOrderActionIntent(
    options.idempotencyKey ? { idempotencyKey: options.idempotencyKey, payloadDigest } : null,
    payloadDigest,
  );

  return executeOrderMutation({
    path: `/v1/orders/${encodeURIComponent(normalizedOrderId)}/entregar`,
    idempotencyKey: intent.idempotencyKey,
    body: JSON.stringify({ codigo: normalizedCode }),
    contentType: 'application/json',
    signal: options.signal,
  });
}

function nonEmptyDetail(detail: string | null | undefined): string | null {
  if (!detail) {
    return null;
  }
  const trimmed = detail.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const INVALIDATING_409_CODES = new Map<
  string,
  Pick<ClassifiedCashierOperationError, 'kind' | 'message'>
>([
  [
    'QR_UTILIZADO',
    {
      kind: 'already_used',
      message: 'Este código de retiro ya fue utilizado anteriormente.',
    },
  ],
  [
    'QR_VENCIDO',
    {
      kind: 'expired',
      message: 'El plazo de retiro de esta orden ya venció.',
    },
  ],
  [
    'ESTADO_INVALIDO',
    {
      kind: 'invalid_state',
      message: 'La orden cambió de estado y ya no admite esta operación.',
    },
  ],
  [
    'IDEMPOTENCY_CONFLICT',
    {
      kind: 'idempotency_conflict',
      message:
        'La clave de confirmación entró en conflicto con otra solicitud previa. Actualiza e intenta nuevamente si corresponde.',
    },
  ],
]);

export function classifyCashierOperationError(
  error: unknown,
  context: 'prepare' | 'deliver' = 'deliver',
): ClassifiedCashierOperationError {
  if (error instanceof ApiRequestError) {
    const code = error.code;
    const status = error.status;
    const detail = nonEmptyDetail(error.detail);

    if (status === 401) {
      return {
        kind: 'unauthorized',
        code,
        status,
        message: 'Tu sesión expiró o dejó de ser válida. Inicia sesión nuevamente para operar en caja.',
        shouldInvalidateSession: true,
        shouldRefreshOrders: false,
        shouldResetDeliveryIntent: true,
        shouldClearValidation: true,
        retryableSameKey: false,
      };
    }

    if (status === 403 || code === 'ASIGNACION_NO_AUTORIZADA') {
      return {
        kind: 'forbidden',
        code,
        status,
        message: detail ?? 'Tu asignación de cajero no está autorizada para esta cafetería.',
        shouldInvalidateSession: true,
        shouldRefreshOrders: false,
        shouldResetDeliveryIntent: true,
        shouldClearValidation: true,
        retryableSameKey: false,
      };
    }

    const mappedConflict = code ? INVALIDATING_409_CODES.get(code) : undefined;
    if (mappedConflict) {
      const prepareStateFallback =
        context === 'prepare' && mappedConflict.kind === 'invalid_state'
          ? 'La orden ya no se encuentra pagada y no puede marcarse lista.'
          : mappedConflict.message;
      return {
        kind: mappedConflict.kind,
        code,
        status,
        message: detail ?? prepareStateFallback,
        shouldInvalidateSession: false,
        shouldRefreshOrders: true,
        shouldResetDeliveryIntent: true,
        shouldClearValidation: true,
        retryableSameKey: false,
      };
    }

    if (status === 409) {
      return {
        kind: 'invalid_state',
        code,
        status,
        message:
          detail ?? 'La orden cambió de estado de forma concurrente. Se actualizarán los pedidos.',
        shouldInvalidateSession: false,
        shouldRefreshOrders: true,
        shouldResetDeliveryIntent: true,
        shouldClearValidation: true,
        retryableSameKey: false,
      };
    }

    if (status === 404 || code === 'ORDEN_NO_ENCONTRADA') {
      return {
        kind: 'not_found',
        code,
        status,
        message: 'No se encontró una orden accesible para tu cafetería asignada.',
        shouldInvalidateSession: false,
        shouldRefreshOrders: true,
        shouldResetDeliveryIntent: true,
        shouldClearValidation: true,
        retryableSameKey: false,
      };
    }

    if (code === 'QR_INVALIDO') {
      return {
        kind: 'invalid_code',
        code,
        status,
        message: detail ?? 'El código de retiro ingresado o escaneado no corresponde a esta orden.',
        shouldInvalidateSession: false,
        shouldRefreshOrders: false,
        shouldResetDeliveryIntent: false,
        shouldClearValidation: false,
        retryableSameKey: false,
      };
    }

    if (status === 400 || status === 422 || code === 'SOLICITUD_INVALIDA') {
      return {
        kind: 'invalid_request',
        code,
        status,
        message: detail ?? 'No se pudo procesar la operación solicitada.',
        shouldInvalidateSession: false,
        shouldRefreshOrders: false,
        shouldResetDeliveryIntent: false,
        shouldClearValidation: false,
        retryableSameKey: false,
      };
    }

    if (status === null || status >= 500 || status === 408 || status === 429) {
      return {
        kind: 'network_or_server',
        code,
        status,
        message:
          'No se pudo completar la operación por un problema temporal de red o del servidor. Puedes reintentar sin duplicar la acción.',
        shouldInvalidateSession: false,
        shouldRefreshOrders: false,
        shouldResetDeliveryIntent: false,
        shouldClearValidation: false,
        retryableSameKey: true,
      };
    }

    return {
      kind: 'invalid_request',
      code,
      status,
      message: detail ?? 'No se pudo completar la operación en caja.',
      shouldInvalidateSession: false,
      shouldRefreshOrders: false,
      shouldResetDeliveryIntent: false,
      shouldClearValidation: false,
      retryableSameKey: false,
    };
  }

  return {
    kind: 'network_or_server',
    code: null,
    status: null,
    message:
      'Error de conexión al comunicarse con el servidor. Puedes reintentar de forma segura sin duplicar la acción.',
    shouldInvalidateSession: false,
    shouldRefreshOrders: false,
    shouldResetDeliveryIntent: false,
    shouldClearValidation: false,
    retryableSameKey: true,
  };
}
