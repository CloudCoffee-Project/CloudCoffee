import type { CashierOrder } from './cashierOrders';
import { ApiRequestError, request } from './httpClient';

export interface PickupValidationResponse {
  orden: CashierOrder;
  expiraAt: string;
}

export type PickupValidationErrorKind =
  | 'empty_code'
  | 'invalid_code'
  | 'not_ready_or_unpaid'
  | 'expired'
  | 'already_used'
  | 'other_cafeteria_or_not_found'
  | 'forbidden'
  | 'network_or_server';

export interface ClassifiedPickupValidationError {
  kind: PickupValidationErrorKind;
  title: string;
  message: string;
  code: string | null;
  status: number | null;
  retryable: boolean;
}

export type CameraErrorKind =
  | 'permission_denied'
  | 'unavailable'
  | 'busy'
  | 'detector_unsupported'
  | 'unknown';

export interface ClassifiedCameraError {
  kind: CameraErrorKind;
  title: string;
  message: string;
  canRetry: boolean;
}

export interface QrDetectedBarcode {
  rawValue?: string;
}

export interface QrBarcodeDetector {
  detect(source: CanvasImageSource): Promise<QrDetectedBarcode[]>;
}

export interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): QrBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

/**
 * Conserva el token como cadena opaca recortando solo espacios exteriores.
 * Nunca interpreta JSON ni atributos embebidos en el contenido del QR.
 */
export function normalizeOpaquePickupCode(rawCode: string): string {
  return rawCode.trim();
}

/** Valida en runtime la forma mínima esperada de la respuesta del servidor. */
export function isServerPickupValidationResponse(value: unknown): value is PickupValidationResponse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.expiraAt !== 'string' || !candidate.expiraAt.trim()) {
    return false;
  }
  if (typeof candidate.orden !== 'object' || candidate.orden === null || Array.isArray(candidate.orden)) {
    return false;
  }
  const orden = candidate.orden as Record<string, unknown>;
  return (
    typeof orden.ordenId === 'string' &&
    typeof orden.codigoOrden === 'string' &&
    typeof orden.cafeteriaId === 'string' &&
    typeof orden.cafeteriaNombre === 'string' &&
    typeof orden.estado === 'string' &&
    typeof orden.montoTotal === 'number' &&
    typeof orden.moneda === 'string' &&
    Array.isArray(orden.items)
  );
}

/**
 * INT2-91: consulta autenticada a POST /v1/orders/validar-retiro.
 * Solo valida contra servidor; no usa Idempotency-Key ni confirma entrega.
 */
export async function validatePickupCode(
  rawCode: string,
  signal?: AbortSignal,
): Promise<PickupValidationResponse> {
  const codigo = normalizeOpaquePickupCode(rawCode);
  if (!codigo) {
    throw new ApiRequestError(
      400,
      'Código requerido',
      'Ingresa o escanea un código de retiro antes de validar.',
      null,
      null,
      [],
      'CODIGO_VACIO',
    );
  }

  const response = await request<unknown>('/v1/orders/validar-retiro', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ codigo }),
    signal,
  });

  if (!isServerPickupValidationResponse(response)) {
    throw new ApiRequestError(
      502,
      'Respuesta inválida del servidor',
      'El servidor devolvió una respuesta incompleta al validar el código de retiro.',
      null,
      null,
      [],
      'RESPUESTA_INVALIDA',
    );
  }

  return response;
}

/** Traduce errores HTTP, de dominio y de red al modelo de feedback del lector de retiro. */
export function classifyPickupValidationError(error: unknown): ClassifiedPickupValidationError {
  if (!(error instanceof ApiRequestError)) {
    return {
      kind: 'network_or_server',
      title: 'No se pudo validar con el servidor',
      message:
        'Ocurrió un error de conexión al consultar la validación del código. Verifica la red e inténtalo nuevamente.',
      code: null,
      status: null,
      retryable: true,
    };
  }

  if (error.code === 'CODIGO_VACIO') {
    return {
      kind: 'empty_code',
      title: 'Código requerido',
      message: error.detail || 'Ingresa o escanea un código de retiro antes de validar.',
      code: error.code,
      status: error.status,
      retryable: false,
    };
  }

  if (error.status === 401 || error.status === 403) {
    return {
      kind: 'forbidden',
      title: 'Acceso o asignación no autorizada',
      message:
        error.detail ||
        'Tu cuenta de cajero no tiene una cafetería asignada autorizada para validar retiros.',
      code: error.code,
      status: error.status,
      retryable: false,
    };
  }

  if (error.status === 400) {
    return {
      kind: 'invalid_code',
      title: 'Código de retiro inválido',
      message:
        error.detail ||
        'El código escaneado o ingresado no es válido, está alterado o no corresponde a un token de retiro.',
      code: error.code,
      status: error.status,
      retryable: false,
    };
  }

  if (error.status === 404) {
    return {
      kind: 'other_cafeteria_or_not_found',
      title: 'Orden de otra cafetería o no disponible',
      message:
        error.detail ||
        'El código no corresponde a una orden accesible dentro de tu cafetería asignada.',
      code: error.code,
      status: error.status,
      retryable: false,
    };
  }

  if (error.status === 409) {
    if (error.code === 'QR_UTILIZADO') {
      return {
        kind: 'already_used',
        title: 'Código ya utilizado',
        message:
          error.detail ||
          'Esta orden ya fue entregada previamente. El código no puede reutilizarse.',
        code: error.code,
        status: error.status,
        retryable: false,
      };
    }

    if (error.code === 'QR_VENCIDO') {
      return {
        kind: 'expired',
        title: 'Código de retiro vencido',
        message:
          error.detail ||
          'El plazo de retiro de esta orden expiró y el código ya no es válido.',
        code: error.code,
        status: error.status,
        retryable: false,
      };
    }

    return {
      kind: 'not_ready_or_unpaid',
      title: 'Pedido impago o no listo para retiro',
      message:
        error.detail ||
        'La orden no tiene pago confirmado o aún no está marcada como lista para retiro.',
      code: error.code,
      status: error.status,
      retryable: false,
    };
  }

  return {
    kind: 'network_or_server',
    title: 'No se pudo validar con el servidor',
    message:
      error.detail ||
      'No fue posible completar la consulta con el servidor. Puedes reintentar la validación.',
    code: error.code,
    status: error.status,
    retryable: true,
  };
}

/** Instancia BarcodeDetector para formato qr_code cuando el navegador lo soporta. */
export async function createQrBarcodeDetector(
  detectorCtor?: BarcodeDetectorConstructor | null,
): Promise<QrBarcodeDetector | null> {
  const resolvedCtor =
    detectorCtor !== undefined
      ? detectorCtor
      : ((globalThis as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector ?? null);

  if (!resolvedCtor) {
    return null;
  }

  if (typeof resolvedCtor.getSupportedFormats === 'function') {
    try {
      const supported = await resolvedCtor.getSupportedFormats();
      if (!supported.includes('qr_code')) {
        return null;
      }
    } catch {
      return null;
    }
  }

  try {
    return new resolvedCtor({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

/** Solicita acceso a la cámara trasera, degradando a cámara genérica ante OverconstrainedError. */
export async function requestBackCameraStream(
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'> | null,
): Promise<MediaStream> {
  const devices =
    mediaDevices !== undefined
      ? mediaDevices
      : typeof navigator !== 'undefined'
        ? navigator.mediaDevices
        : null;

  if (!devices || typeof devices.getUserMedia !== 'function') {
    const unavailableError = new Error(
      'Este navegador o dispositivo no dispone de acceso a cámara.',
    );
    unavailableError.name = 'NotFoundError';
    throw unavailableError;
  }

  try {
    return await devices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'OverconstrainedError') {
      return devices.getUserMedia({ video: true, audio: false });
    }
    throw error;
  }
}

/** Detiene de forma segura todas las pistas de video activas de un MediaStream. */
export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignorar errores al liberar pistas de cámara ya cerradas
    }
  }
}

/** Clasifica errores de acceso a cámara para orientar al cajero hacia reintento o ingreso manual. */
export function classifyCameraError(error: unknown): ClassifiedCameraError {
  const name =
    error instanceof Error || (typeof error === 'object' && error !== null && 'name' in error)
      ? String((error as { name: unknown }).name)
      : '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      kind: 'permission_denied',
      title: 'Permiso de cámara denegado',
      message:
        'Habilita el permiso de cámara en tu navegador para escanear códigos QR, o utiliza el ingreso manual del token opaco.',
      canRetry: true,
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return {
      kind: 'unavailable',
      title: 'Cámara no disponible',
      message:
        'No se detectó una cámara disponible en este dispositivo o navegador. Puedes ingresar el token opaco manualmente.',
      canRetry: false,
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      kind: 'busy',
      title: 'No se pudo iniciar la cámara',
      message:
        'La cámara está siendo utilizada por otra aplicación o falló al abrirse. Intenta nuevamente o usa el ingreso manual.',
      canRetry: true,
    };
  }

  return {
    kind: 'unknown',
    title: 'Error al acceder a la cámara',
    message:
      'No fue posible iniciar el lector QR por cámara. Puedes reintentar o ingresar el código manualmente.',
    canRetry: true,
  };
}
