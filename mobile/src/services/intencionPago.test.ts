// src/services/intencionPago.test.ts
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  generarIdempotencyKey,
  guardarIntencionPago,
  INTENCION_PAGO_STORAGE_KEY,
  leerIntencionPago,
  limpiarIntencionPago,
} from './intencionPago';

jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

const mockGetItem = AsyncStorage.getItem as unknown as jest.Mock;
const mockSetItem = AsyncStorage.setItem as unknown as jest.Mock;
const mockRemoveItem = AsyncStorage.removeItem as unknown as jest.Mock;

const CLAVE = '123e4567-e89b-42d3-a456-426614174000';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

beforeEach(() => {
  mockGetItem.mockClear();
  mockSetItem.mockClear();
  mockRemoveItem.mockClear();
  mockGetItem.mockResolvedValue(null);
});

describe('persistencia de la intención de pago Checkout Pro', () => {
  it('guarda y recupera compraId y clave', async () => {
    const intencion = { compraId: 'cmp-1', idempotencyKey: CLAVE };

    await guardarIntencionPago(intencion);

    expect(mockSetItem).toHaveBeenCalledWith(INTENCION_PAGO_STORAGE_KEY, JSON.stringify(intencion));

    mockGetItem.mockResolvedValue(JSON.stringify(intencion));
    await expect(leerIntencionPago()).resolves.toEqual(intencion);
  });

  it('permite una intención todavía sin compra', async () => {
    const intencion = { idempotencyKey: CLAVE };
    mockGetItem.mockResolvedValue(JSON.stringify(intencion));

    await expect(leerIntencionPago()).resolves.toEqual(intencion);
  });

  it('ignora campos extra de versiones anteriores', async () => {
    mockGetItem.mockResolvedValue(
      JSON.stringify({ compraId: 'cmp-1', idempotencyKey: CLAVE, escenario: 'aprobar' })
    );
    await expect(leerIntencionPago()).resolves.toEqual({
      compraId: 'cmp-1',
      idempotencyKey: CLAVE,
    });
  });

  it('no revive datos ausentes, corruptos ni inválidos', async () => {
    mockGetItem.mockResolvedValueOnce(null);
    await expect(leerIntencionPago()).resolves.toBeNull();

    mockGetItem.mockResolvedValueOnce('{no es json');
    await expect(leerIntencionPago()).resolves.toBeNull();

    mockGetItem.mockResolvedValueOnce(JSON.stringify({ idempotencyKey: 'no-uuid' }));
    await expect(leerIntencionPago()).resolves.toBeNull();
  });

  it('borra la intención cuando el pago terminó', async () => {
    await limpiarIntencionPago();
    expect(mockRemoveItem).toHaveBeenCalledWith(INTENCION_PAGO_STORAGE_KEY);
  });

  it('genera UUID v4 para la Idempotency-Key', () => {
    expect(generarIdempotencyKey()).toMatch(UUID_V4);
    expect(generarIdempotencyKey()).not.toBe(generarIdempotencyKey());
  });
});
