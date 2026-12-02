// src/__tests__/pagos-qr-servicios.test.ts
import { httpClient } from '../services/httpClient';
import { obtenerCompra } from '../services/compras';
import { obtenerOrden, obtenerQrRetiro } from '../services/ordenes';
import { consultarPago, iniciarPago } from '../services/pagos';

jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

// El contrato por defecto es Checkout Pro; el modo simulado se prueba aparte.
jest.mock('../config/pago', () => ({
  PAGO_SIMULADO: false,
  ESCENARIO_PAGO_SIMULADO: 'aprobar',
}));

jest.mock('../services/httpClient', () => ({
  httpClient: {
    get: jest.fn(),
    post: jest.fn(),
  },
  toApiError: jest.fn((e: unknown) => e),
}));

const mockGet = httpClient.get as unknown as jest.Mock;
const mockPost = httpClient.post as unknown as jest.Mock;

const PAGO = {
  pagoId: 'pago-1',
  compraId: 'cmp-1',
  estado: 'pendiente',
  motivo: 'esperando_proveedor',
  montoTotal: 1800,
  moneda: 'CLP',
  simulado: false,
  proveedor: 'mercadopago_sandbox',
  initPoint: 'https://sandbox.mercadopago.cl/checkout/v1/redirect?pref_id=test',
  paymentId: 'pay-1',
  preferenciaId: 'pref-1',
  entorno: 'sandbox',
  expiraAt: '2026-01-01T01:00:00Z',
  creadoAt: '2026-01-01T00:00:00Z',
  actualizadoAt: '2026-01-01T00:00:00Z',
  version: 1,
};

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockGet.mockResolvedValue({ data: PAGO });
  mockPost.mockResolvedValue({ data: PAGO });
});

describe('servicios de pago Checkout Pro y retiro', () => {
  it('iniciarPago envía canalRetorno mobile con Idempotency-Key UUID', async () => {
    const resultado = await iniciarPago('cmp-1');

    expect(resultado).toEqual(PAGO);
    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockPost.mock.calls[0];
    expect(url).toBe('/v1/compras/cmp-1/pago');
    expect(body).toEqual({ canalRetorno: 'mobile' });
    expect(config.headers['Idempotency-Key']).toMatch(UUID_V4);
  });

  it('iniciarPago reutiliza la Idempotency-Key entregada', async () => {
    const clave = '123e4567-e89b-42d3-a456-426614174000';
    await iniciarPago('cmp-1', clave);
    const config = mockPost.mock.calls[0][2];
    expect(config.headers['Idempotency-Key']).toBe(clave);
  });

  it('consultarPago lee el estado real del pago', async () => {
    await consultarPago('cmp-1');
    expect(mockGet).toHaveBeenCalledWith('/v1/compras/cmp-1/pago');
  });

  it('obtenerCompra lee la compra puntual con sus órdenes y pago', async () => {
    await obtenerCompra('cmp-1');
    expect(mockGet).toHaveBeenCalledWith('/v1/compras/cmp-1');
  });

  it('obtenerOrden y obtenerQrRetiro usan el ordenId del backend', async () => {
    await obtenerOrden('orden-1');
    await obtenerQrRetiro('orden-1');

    expect(mockGet).toHaveBeenNthCalledWith(1, '/v1/orders/orden-1');
    expect(mockGet).toHaveBeenNthCalledWith(2, '/v1/orders/orden-1/qr');
  });
});
