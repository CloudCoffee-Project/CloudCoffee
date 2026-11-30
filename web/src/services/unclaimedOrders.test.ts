import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, request } from './httpClient';
import {
  classifyUnclaimedReviewError,
  resolveUnclaimedIntent,
  submitUnclaimedOrderReview,
  type UnclaimedOrderItem,
  validateAndBuildUnclaimedPlan,
} from './unclaimedOrders';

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

const itemsFixture: UnclaimedOrderItem[] = [
  {
    ordenItemId: 'item-b',
    ofertaId: 'oferta-b',
    productoId: 'prod-b',
    productoNombre: 'Muffin Arándano',
    cantidad: 3,
    precioUnitario: 1800,
    subtotal: 5400,
  },
  {
    ordenItemId: 'item-a',
    ofertaId: 'oferta-a',
    productoId: 'prod-a',
    productoNombre: 'Café Filtrado',
    cantidad: 2,
    precioUnitario: 1500,
    subtotal: 3000,
  },
];

describe('unclaimedOrders service (INT2-137)', () => {
  it('construye un plan mixto canónico ordenado por ordenItemId y decision omitiendo cantidades cero', () => {
    const plan = validateAndBuildUnclaimedPlan('ord-1', itemsFixture, {
      'item-b': { reingresar: '2', descartar: '1' },
      'item-a': { reingresar: '0', descartar: '2' },
    });

    expect(plan.valid).toBe(true);
    expect(plan.totalOriginal).toBe(5);
    expect(plan.totalReingresar).toBe(2);
    expect(plan.totalDescartar).toBe(3);
    expect(plan.payload?.items).toEqual([
      {
        ordenItemId: 'item-a',
        ofertaId: 'oferta-a',
        decision: 'DESCARTAR',
        cantidad: 2,
      },
      {
        ordenItemId: 'item-b',
        ofertaId: 'oferta-b',
        decision: 'DESCARTAR',
        cantidad: 1,
      },
      {
        ordenItemId: 'item-b',
        ofertaId: 'oferta-b',
        decision: 'REINGRESAR',
        cantidad: 2,
      },
    ]);
  });

  it('rechaza cantidades incompletas, superiores, negativas y decimales', () => {
    const incomplete = validateAndBuildUnclaimedPlan('ord-1', itemsFixture, {
      'item-b': { reingresar: '1', descartar: '1' },
      'item-a': { reingresar: '2', descartar: '0' },
    });
    expect(incomplete.valid).toBe(false);
    expect(incomplete.itemErrors['item-b']).toMatch(/incompleta/i);

    const excess = validateAndBuildUnclaimedPlan('ord-1', itemsFixture, {
      'item-b': { reingresar: '2', descartar: '2' },
      'item-a': { reingresar: '2', descartar: '0' },
    });
    expect(excess.valid).toBe(false);
    expect(excess.itemErrors['item-b']).toMatch(/supera la cantidad original/i);

    const negative = validateAndBuildUnclaimedPlan('ord-1', itemsFixture, {
      'item-b': { reingresar: '-1', descartar: '4' },
      'item-a': { reingresar: '2', descartar: '0' },
    });
    expect(negative.valid).toBe(false);
    expect(negative.itemErrors['item-b']).toMatch(/negativas/i);

    const decimal = validateAndBuildUnclaimedPlan('ord-1', itemsFixture, {
      'item-b': { reingresar: '1.5', descartar: '1.5' },
      'item-a': { reingresar: '2', descartar: '0' },
    });
    expect(decimal.valid).toBe(false);
    expect(decimal.itemErrors['item-b']).toMatch(/enteras/i);
  });

  it('reutiliza la misma clave de intención si ordenId y decisión coinciden y rota al cambiar contenido', () => {
    let seq = 0;
    const nextKey = () => `uuid-key-${++seq}`;

    const first = resolveUnclaimedIntent(null, 'ord-1', 'sig-mixta-1', nextKey);
    const retrySame = resolveUnclaimedIntent(first, 'ord-1', 'sig-mixta-1', nextKey);
    const edited = resolveUnclaimedIntent(retrySame, 'ord-1', 'sig-distinta-2', nextKey);
    const otherOrder = resolveUnclaimedIntent(edited, 'ord-2', 'sig-distinta-2', nextKey);

    expect(first.key).toBe('uuid-key-1');
    expect(retrySame.key).toBe('uuid-key-1');
    expect(edited.key).toBe('uuid-key-2');
    expect(otherOrder.key).toBe('uuid-key-3');
  });

  it('detecta encabezado Idempotency-Replayed cuando el backend reproduce una revisión previa', async () => {
    const responseBody = {
      orden: {
        ordenId: 'ord-1',
        compraId: 'comp-1',
        codigoOrden: 'ORD-1',
        cafeteriaId: 'caf-1',
        cafeteriaNombre: 'Central',
        estado: 'no_retirado_final',
        montoTotal: 8400,
        moneda: 'CLP',
        items: itemsFixture,
        reservaExpiraAt: null,
        retiroHasta: '2026-11-30T16:00:00Z',
        entregadoAt: null,
        creadoAt: '2026-11-30T14:00:00Z',
        actualizadoAt: '2026-11-30T16:10:00Z',
        version: 4,
      },
      revisadoPor: 'actor-1',
      revisadoAt: '2026-11-30T16:10:00Z',
      items: [],
    };

    vi.mocked(request).mockResolvedValueOnce(
      new Response(JSON.stringify(responseBody), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Replayed': 'true',
        },
      }),
    );

    const result = await submitUnclaimedOrderReview(
      'ord-1',
      {
        items: [
          {
            ordenItemId: 'item-a',
            ofertaId: 'oferta-a',
            decision: 'DESCARTAR',
            cantidad: 2,
          },
        ],
      },
      'key-replay-1',
    );

    expect(result.replayed).toBe(true);
    expect(result.data.orden.estado).toBe('no_retirado_final');
  });

  it('clasifica errores transitorios 503, concurrencia 409 y permisos 403', () => {
    expect(
      classifyUnclaimedReviewError(
        new ApiRequestError(503, 'Pendiente', 'Catálogo temporalmente no disponible', null, null, [], 'OPERACION_PENDIENTE'),
      ).kind,
    ).toBe('recoverable_pending');

    expect(
      classifyUnclaimedReviewError(
        new ApiRequestError(409, 'Conflicto', 'Ya cerrada', null, null, [], 'ESTADO_INVALIDO'),
      ).kind,
    ).toBe('concurrent_or_finalized');

    expect(
      classifyUnclaimedReviewError(
        new ApiRequestError(403, 'Denegado', 'Sin asignación', null, null, [], 'ASIGNACION_NO_AUTORIZADA'),
      ).kind,
    ).toBe('forbidden');
  });
});
