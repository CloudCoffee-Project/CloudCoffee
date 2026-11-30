import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, request } from './httpClient';
import {
  classifyCameraError,
  classifyPickupValidationError,
  createQrBarcodeDetector,
  normalizeOpaquePickupCode,
  requestBackCameraStream,
  stopMediaStream,
  validatePickupCode,
} from './pickupValidation';

vi.mock('../config/env', () => ({
  env: {
    appTitle: 'CloudCoffee Test',
    apiBaseUrl: 'http://localhost:18080',
  },
}));

vi.mock('./httpClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./httpClient')>()),
  request: vi.fn(),
}));

describe('pickupValidation service (INT2-91)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('envía POST /v1/orders/validar-retiro con {"codigo"} sin Idempotency-Key ni parsear contenido QR', async () => {
    const serverOrder = {
      ordenId: 'ord-901',
      compraId: 'comp-901',
      codigoOrden: 'ORD-901',
      cafeteriaId: 'caf-1',
      cafeteriaNombre: 'Cafetería Central',
      estado: 'listo_para_retiro',
      montoTotal: 3600,
      moneda: 'CLP',
      items: [
        {
          ordenItemId: 'item-1',
          ofertaId: 'of-1',
          productoId: 'prod-1',
          productoNombre: 'Café americano',
          cantidad: 2,
          precioUnitario: 1800,
          subtotal: 3600,
        },
      ],
      reservaExpiraAt: null,
      retiroHasta: '2026-11-30T20:00:00Z',
      entregadoAt: null,
      creadoAt: '2026-11-30T18:00:00Z',
      actualizadoAt: '2026-11-30T18:05:00Z',
      version: 2,
    };

    vi.mocked(request).mockResolvedValueOnce({
      orden: serverOrder,
      expiraAt: '2026-11-30T20:00:00Z',
    });

    const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
    const result = await validatePickupCode(`  ${token}  `);

    expect(result.orden.codigoOrden).toBe('ORD-901');
    expect(request).toHaveBeenCalledTimes(1);
    const [path, init] = vi.mocked(request).mock.calls[0];
    expect(path).toBe('/v1/orders/validar-retiro');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBeUndefined();
    expect(JSON.parse(String(init?.body))).toEqual({ codigo: token });
  });

  it('trata JSON forjado dentro del QR como cadena opaca y no lo interpreta localmente', async () => {
    const forgedQr = '{"codigoOrden":"ORD-FAKE","estado":"listo_para_retiro"}';
    expect(normalizeOpaquePickupCode(` ${forgedQr} `)).toBe(forgedQr);

    vi.mocked(request).mockRejectedValueOnce(
      new ApiRequestError(
        400,
        'No se pudo completar el retiro',
        'El código de retiro no es válido para esta operación.',
        '/problems/qr-invalido',
        '/orders/validar-retiro',
        [],
        'QR_INVALIDO',
      ),
    );

    await expect(validatePickupCode(forgedQr)).rejects.toMatchObject({
      status: 400,
      code: 'QR_INVALIDO',
    });

    const [, init] = vi.mocked(request).mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({ codigo: forgedQr });
  });

  it('rechaza localmente códigos vacíos sin consultar al servidor y rechaza respuestas incompletas', async () => {
    await expect(validatePickupCode('   ')).rejects.toMatchObject({
      status: 400,
      code: 'CODIGO_VACIO',
    });
    expect(request).not.toHaveBeenCalled();

    vi.mocked(request).mockResolvedValueOnce({ orden: { codigoOrden: 'ORD-1' } });
    await expect(validatePickupCode('token-valido-123')).rejects.toMatchObject({
      status: 502,
      code: 'RESPUESTA_INVALIDA',
    });
  });

  it('clasifica correctamente todos los tipos de error de validación', () => {
    expect(
      classifyPickupValidationError(
        new ApiRequestError(400, 'Requerido', 'Falta código', null, null, [], 'CODIGO_VACIO'),
      ),
    ).toMatchObject({ kind: 'empty_code', retryable: false });

    expect(
      classifyPickupValidationError(
        new ApiRequestError(400, 'Inválido', 'QR alterado', null, null, [], 'QR_INVALIDO'),
      ),
    ).toMatchObject({ kind: 'invalid_code', retryable: false });

    expect(
      classifyPickupValidationError(
        new ApiRequestError(409, 'Estado inválido', 'No listo', null, null, [], 'ESTADO_INVALIDO'),
      ),
    ).toMatchObject({ kind: 'not_ready_or_unpaid', retryable: false });

    expect(
      classifyPickupValidationError(
        new ApiRequestError(409, 'Vencido', 'Plazo expirado', null, null, [], 'QR_VENCIDO'),
      ),
    ).toMatchObject({ kind: 'expired', retryable: false });

    expect(
      classifyPickupValidationError(
        new ApiRequestError(409, 'Usado', 'Ya entregado', null, null, [], 'QR_UTILIZADO'),
      ),
    ).toMatchObject({ kind: 'already_used', retryable: false });

    expect(
      classifyPickupValidationError(
        new ApiRequestError(404, 'No encontrado', 'Otra cafetería', null, null, [], 'ORDEN_NO_ENCONTRADA'),
      ),
    ).toMatchObject({ kind: 'other_cafeteria_or_not_found', retryable: false });

    expect(
      classifyPickupValidationError(
        new ApiRequestError(403, 'Prohibido', 'Sin asignación', null, null, [], 'ASIGNACION_NO_AUTORIZADA'),
      ),
    ).toMatchObject({ kind: 'forbidden', retryable: false });

    expect(classifyPickupValidationError(new Error('Network down'))).toMatchObject({
      kind: 'network_or_server',
      retryable: true,
    });
  });

  it('gestiona cámara QR, fallback de restricciones, detección no soportada y errores de cámara', async () => {
    expect(classifyCameraError(Object.assign(new Error('Denied'), { name: 'NotAllowedError' }))).toMatchObject({
      kind: 'permission_denied',
      canRetry: true,
    });
    expect(classifyCameraError(Object.assign(new Error('Missing'), { name: 'NotFoundError' }))).toMatchObject({
      kind: 'unavailable',
      canRetry: false,
    });
    expect(classifyCameraError(Object.assign(new Error('Busy'), { name: 'NotReadableError' }))).toMatchObject({
      kind: 'busy',
      canRetry: true,
    });
    expect(classifyCameraError(new Error('Other'))).toMatchObject({
      kind: 'unknown',
      canRetry: true,
    });

    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('Constraint'), { name: 'OverconstrainedError' }))
      .mockResolvedValueOnce(fakeStream);

    const stream = await requestBackCameraStream({ getUserMedia });
    expect(stream).toBe(fakeStream);
    expect(getUserMedia).toHaveBeenNthCalledWith(1, {
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { video: true, audio: false });

    stopMediaStream(stream);
    expect(stopTrack).toHaveBeenCalledTimes(1);

    // Detector sin soporte de qr_code devuelve null
    const noQrDetector = await createQrBarcodeDetector({
      getSupportedFormats: async () => ['ean_13'],
      prototype: {},
    } as unknown as Parameters<typeof createQrBarcodeDetector>[0]);
    expect(noQrDetector).toBeNull();
    expect(await createQrBarcodeDetector(null)).toBeNull();
  });
});
