// src/__tests__/pagos-simulado.test.ts
//
// El backend de docker-compose corre por defecto con ORDER_PAYMENT_PROVIDER=simulado.
// Para QA local sin credenciales de Mercado Pago, la app puede arrancar con
// EXPO_PUBLIC_PAYMENT_MODE=simulado: en ese modo el checkout debe enviar el
// contrato del pago simulado ({ escenario }) y no el de Checkout Pro.
import { httpClient } from '../services/httpClient';
import { iniciarPago } from '../services/pagos';

jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

jest.mock('../config/pago', () => ({
  PAGO_SIMULADO: true,
  ESCENARIO_PAGO_SIMULADO: 'aprobar',
}));

jest.mock('../services/httpClient', () => ({
  httpClient: {
    get: jest.fn(),
    post: jest.fn(),
  },
  toApiError: jest.fn((e: unknown) => e),
}));

const mockPost = httpClient.post as unknown as jest.Mock;

const PAGO_SIMULADO = {
  pagoId: 'pago-1',
  compraId: 'cmp-1',
  estado: 'aprobado',
  motivo: 'aprobacion_simulada',
  montoTotal: 1800,
  moneda: 'CLP',
  simulado: true,
  proveedor: 'simulado',
  creadoAt: '2026-01-01T00:00:00Z',
  actualizadoAt: '2026-01-01T00:00:00Z',
  version: 1,
};

beforeEach(() => {
  mockPost.mockReset();
  mockPost.mockResolvedValue({ data: PAGO_SIMULADO });
});

describe('iniciarPago en modo simulado', () => {
  it('envía { escenario: aprobar } al pago simulado de Order', async () => {
    const resultado = await iniciarPago('cmp-1');

    expect(resultado).toEqual(PAGO_SIMULADO);
    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockPost.mock.calls[0];
    expect(url).toBe('/v1/compras/cmp-1/pago');
    expect(body).toEqual({ escenario: 'aprobar' });
    expect(config.headers['Idempotency-Key']).toBeDefined();
  });

  it('no envía canalRetorno en modo simulado', async () => {
    await iniciarPago('cmp-1');

    expect(mockPost.mock.calls[0][1]).not.toHaveProperty('canalRetorno');
  });
});
