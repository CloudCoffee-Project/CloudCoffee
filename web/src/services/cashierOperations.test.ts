import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CashierOrder } from './cashierOrders';
import {
  classifyCashierOperationError,
  confirmOrderDelivery,
  markOrderReady,
  parseOrderMutationResponse,
  resolveOrderActionIntent,
} from './cashierOperations';
import { ApiRequestError, request } from './httpClient';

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

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function makeOrder(overrides: Partial<CashierOrder> = {}): CashierOrder {
  return {
    ordenId: 'ord-100',
    compraId: 'comp-100',
    codigoOrden: 'ORD-100',
    cafeteriaId: 'caf-1',
    cafeteriaNombre: 'Cafetería Central',
    estado: 'listo_para_retiro',
    montoTotal: 3200,
    moneda: 'CLP',
    items: [
      {
        ordenItemId: 'item-1',
        ofertaId: 'of-1',
        productoId: 'prod-1',
        productoNombre: 'Latte doble',
        cantidad: 1,
        precioUnitario: 3200,
        subtotal: 3200,
      },
    ],
    reservaExpiraAt: null,
    retiroHasta: '2026-11-30T21:00:00Z',
    entregadoAt: null,
    creadoAt: '2026-11-30T18:00:00Z',
    actualizadoAt: '2026-11-30T18:10:00Z',
    version: 2,
    ...overrides,
  };
}

describe('cashierOperations service (INT2-92)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('markOrderReady envía POST /v1/orders/{ordenId}/listo con Idempotency-Key UUID y sin cuerpo JSON', async () => {
    const serverOrder = makeOrder({ estado: 'listo_para_retiro', version: 2 });
    vi.mocked(request).mockResolvedValueOnce(
      new Response(JSON.stringify(serverOrder), { status: 200 }),
    );

    const result = await markOrderReady('  ord-100  ');

    expect(result.order).toEqual(serverOrder);
    expect(result.replayed).toBe(false);
    expect(result.idempotencyKey).toMatch(UUID_V4_REGEX);

    expect(request).toHaveBeenCalledTimes(1);
    const [path, init] = vi.mocked(request).mock.calls[0];
    expect(path).toBe('/v1/orders/ord-100/listo');
    expect(init?.method).toBe('POST');
    expect(init?.responseType).toBe('response');
    expect(init?.body).toBeUndefined();

    const headers = init?.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe(result.idempotencyKey);
    expect('Content-Type' in headers).toBe(false);
  });

  it('markOrderReady detecta replay idempotente cuando Idempotency-Replayed es true', async () => {
    const fixedKey = '11111111-1111-4111-8111-111111111111';
    const serverOrder = makeOrder({ estado: 'listo_para_retiro', version: 2 });
    vi.mocked(request).mockResolvedValueOnce(
      new Response(JSON.stringify(serverOrder), {
        status: 200,
        headers: { 'Idempotency-Replayed': 'true' },
      }),
    );

    const result = await markOrderReady('ord-100', { idempotencyKey: fixedKey });

    expect(result.replayed).toBe(true);
    expect(result.idempotencyKey).toBe(fixedKey);
    expect(result.order).toEqual(serverOrder);
  });

  it('confirmOrderDelivery envía {"codigo"} recortado, Content-Type JSON e Idempotency-Key estable', async () => {
    const fixedKey = '22222222-2222-4222-8222-222222222222';
    const deliveredOrder = makeOrder({
      ordenId: 'ord-101',
      estado: 'entregado',
      entregadoAt: '2026-11-30T19:15:00Z',
      version: 3,
    });
    vi.mocked(request).mockResolvedValueOnce(
      new Response(JSON.stringify(deliveredOrder), {
        status: 200,
        headers: { 'Idempotency-Replayed': 'true' },
      }),
    );

    const result = await confirmOrderDelivery(
      'ord-101',
      '  AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde  ',
      { idempotencyKey: fixedKey },
    );

    expect(result.order).toEqual(deliveredOrder);
    expect(result.replayed).toBe(true);
    expect(result.idempotencyKey).toBe(fixedKey);

    const [path, init] = vi.mocked(request).mock.calls[0];
    expect(path).toBe('/v1/orders/ord-101/entregar');
    expect(init?.method).toBe('POST');
    expect(init?.responseType).toBe('response');
    expect(init?.body).toBe(
      JSON.stringify({ codigo: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde' }),
    );
    const headers = init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Idempotency-Key']).toBe(fixedKey);
  });

  it('confirmOrderDelivery rechaza localmente códigos vacíos con 400 QR_INVALIDO', async () => {
    await expect(confirmOrderDelivery('ord-100', '   ')).rejects.toMatchObject({
      status: 400,
      code: 'QR_INVALIDO',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('resolveOrderActionIntent conserva la clave ante mismo payloadDigest y la renueva si cambia', () => {
    const initial = resolveOrderActionIntent(null, 'deliver:ord-1:tokenA');
    expect(initial.idempotencyKey).toMatch(UUID_V4_REGEX);

    const reused = resolveOrderActionIntent(initial, 'deliver:ord-1:tokenA');
    expect(reused).toBe(initial);

    const rotated = resolveOrderActionIntent(initial, 'deliver:ord-1:tokenB');
    expect(rotated.idempotencyKey).toMatch(UUID_V4_REGEX);
    expect(rotated.idempotencyKey).not.toBe(initial.idempotencyKey);
  });

  it('parseOrderMutationResponse rechaza JSON inválido o payload incompleto', async () => {
    await expect(
      parseOrderMutationResponse(new Response('not-json', { status: 200 })),
    ).rejects.toBeInstanceOf(ApiRequestError);

    await expect(
      parseOrderMutationResponse({ ordenId: '', codigoOrden: 'X' }),
    ).rejects.toBeInstanceOf(ApiRequestError);
  });

  it('classifyCashierOperationError mapea 401, 403, conflictos 409, 404, QR_INVALIDO y 503/red', () => {
    expect(
      classifyCashierOperationError(new ApiRequestError(401, 'No autenticado', 'Token expirado')),
    ).toMatchObject({
      kind: 'unauthorized',
      shouldInvalidateSession: true,
      retryableSameKey: false,
    });

    expect(
      classifyCashierOperationError(
        new ApiRequestError(
          403,
          'Prohibido',
          'Sin asignación vigente.',
          null,
          null,
          [],
          'ASIGNACION_NO_AUTORIZADA',
        ),
      ),
    ).toMatchObject({
      kind: 'forbidden',
      shouldInvalidateSession: true,
      retryableSameKey: false,
    });

    for (const code of ['QR_UTILIZADO', 'QR_VENCIDO', 'ESTADO_INVALIDO', 'IDEMPOTENCY_CONFLICT']) {
      expect(
        classifyCashierOperationError(
          new ApiRequestError(409, 'Conflicto', `Detalle ${code}`, null, null, [], code),
        ),
      ).toMatchObject({
        shouldInvalidateSession: false,
        shouldRefreshOrders: true,
        shouldResetDeliveryIntent: true,
        shouldClearValidation: true,
        retryableSameKey: false,
      });
    }

    expect(
      classifyCashierOperationError(
        new ApiRequestError(
          404,
          'No encontrada',
          'Orden de otra cafetería',
          null,
          null,
          [],
          'ORDEN_NO_ENCONTRADA',
        ),
      ),
    ).toMatchObject({
      kind: 'not_found',
      shouldRefreshOrders: true,
      shouldClearValidation: true,
      retryableSameKey: false,
    });

    expect(
      classifyCashierOperationError(
        new ApiRequestError(400, 'Inválido', 'Código incorrecto', null, null, [], 'QR_INVALIDO'),
      ),
    ).toMatchObject({
      kind: 'invalid_code',
      shouldRefreshOrders: false,
      retryableSameKey: false,
    });

    expect(
      classifyCashierOperationError(new ApiRequestError(503, 'Temporal', 'Backend no disponible')),
    ).toMatchObject({
      kind: 'network_or_server',
      retryableSameKey: true,
      shouldResetDeliveryIntent: false,
      shouldClearValidation: false,
    });

    expect(classifyCashierOperationError(new TypeError('Failed to fetch'))).toMatchObject({
      kind: 'network_or_server',
      retryableSameKey: true,
      shouldClearValidation: false,
    });
  });
});
