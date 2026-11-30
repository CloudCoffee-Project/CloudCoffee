import { beforeEach, expect, it, vi } from 'vitest';
import { getPickupCode, pickupCodeEnabled } from './pickup';
import { request } from './httpClient';
import type { PurchaseOrder } from './purchases';

vi.mock('../config/env', () => ({ env: { apiBaseUrl: 'http://localhost:18080' } }));
vi.mock('./httpClient', async original => ({ ...await original<typeof import('./httpClient')>(), request: vi.fn() }));

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const orden = (extra: Partial<PurchaseOrder>): PurchaseOrder => ({ ordenId: 'o', cafeteriaNombre: 'Central',
  estado: 'listo_para_retiro', montoTotal: 1, ...extra });

beforeEach(() => vi.clearAllMocks());

it('solo habilita el QR con la orden lista y antes de su plazo', () => {
  const ahora = Date.parse('2026-11-23T16:00:00Z');
  expect(pickupCodeEnabled(orden({ retiroHasta: '2026-11-23T18:00:00Z' }), ahora)).toBe(true);
  expect(pickupCodeEnabled(orden({ retiroHasta: '2026-11-23T16:00:00Z' }), ahora)).toBe(false);
  for (const estado of ['pendiente_pago', 'pagado', 'entregado', 'cancelado', 'no_retirado_final']) {
    expect(pickupCodeEnabled(orden({ estado, retiroHasta: '2026-11-23T18:00:00Z' }), ahora)).toBe(false);
  }
});

it('consulta la ruta de la orden y acepta solo el token opaco de esa orden', async () => {
  vi.mocked(request).mockResolvedValueOnce({ ordenId: 'o', codigo: TOKEN, expiraAt: '2026-11-23T18:00:00Z' });
  await expect(getPickupCode('o')).resolves.toMatchObject({ codigo: TOKEN });
  expect(request).toHaveBeenCalledWith('/v1/orders/o/qr', { signal: undefined });

  for (const respuesta of [
    { ordenId: 'otra', codigo: TOKEN, expiraAt: '2026-11-23T18:00:00Z' },
    { ordenId: 'o', codigo: '{"orden":"o","estado":"listo"}', expiraAt: '2026-11-23T18:00:00Z' },
    { ordenId: 'o', codigo: TOKEN, expiraAt: 'mañana' },
  ]) {
    vi.mocked(request).mockResolvedValueOnce(respuesta);
    await expect(getPickupCode('o')).rejects.toThrow('Credencial de retiro inválida');
  }
});
