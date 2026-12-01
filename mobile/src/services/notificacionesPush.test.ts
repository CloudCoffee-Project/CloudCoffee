// src/services/notificacionesPush.test.ts
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { httpClient } from './httpClient';
import {
  eliminarRegistroPush,
  eliminarTokenEnBackend,
  registrarTokenEnBackend,
  rutaDeNotificacion,
  urlDeNotificacion,
} from './notificacionesPush';

// AsyncStorage no existe como módulo nativo en Jest; se mockea su superficie.
jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

// expo-notifications carga módulos nativos y registra auto-registration al
// importar; se mockea la superficie que usa el servicio para aislar el test.
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  getDevicePushTokenAsync: jest.fn(async () => ({ data: 'token-fcm', type: 'android' })),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  clearLastNotificationResponseAsync: jest.fn(async () => undefined),
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  AndroidImportance: { HIGH: 6, MAX: 7 },
  IosAuthorizationStatus: {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  },
}));

describe('urlDeNotificacion', () => {
  it('extrae una ruta interna válida desde data.url', () => {
    expect(urlDeNotificacion({ url: '/(cliente)/orden/abc' })).toBe('/(cliente)/orden/abc');
  });

  it('devuelve null cuando no hay url', () => {
    expect(urlDeNotificacion(undefined)).toBeNull();
    expect(urlDeNotificacion({})).toBeNull();
    expect(urlDeNotificacion({ url: 42 })).toBeNull();
  });

  it('ignora enlaces externos (protocolo o //)', () => {
    expect(urlDeNotificacion({ url: 'https://evil.example.com' })).toBeNull();
    expect(urlDeNotificacion({ url: '//evil.example.com' })).toBeNull();
  });

  it('ignora rutas que no son internas (sin / inicial)', () => {
    expect(urlDeNotificacion({ url: 'cliente/carrito' })).toBeNull();
  });

  it('nunca navega a flujos de autenticación desde una notificación', () => {
    expect(urlDeNotificacion({ url: '/(auth)/login' })).toBeNull();
  });
});

describe('rutaDeNotificacion (INT4-141)', () => {
  it('abre el detalle del producto cuando el payload trae productoId', () => {
    expect(rutaDeNotificacion({ productoId: 'producto-1' })).toBe('/(cliente)/producto/producto-1');
  });

  it('abre el seguimiento en vivo cuando el payload trae ordenId', () => {
    expect(rutaDeNotificacion({ ordenId: 'orden-1' })).toBe(
      '/(cliente)/seguimientos?ordenId=orden-1'
    );
  });

  it('prioriza productoId y ordenId sobre data.url', () => {
    expect(
      rutaDeNotificacion({
        productoId: 'producto-1',
        ordenId: 'orden-1',
        url: '/(cliente)/mis-compras',
      })
    ).toBe('/(cliente)/producto/producto-1');

    expect(rutaDeNotificacion({ ordenId: 'orden-1', url: '/(cliente)/orden/orden-1' })).toBe(
      '/(cliente)/seguimientos?ordenId=orden-1'
    );
  });

  it('usa data.url como respaldo cuando no hay ids de producto ni orden', () => {
    expect(rutaDeNotificacion({ compraId: 'compra-1', url: '/(cliente)/mis-compras' })).toBe(
      '/(cliente)/mis-compras'
    );
  });

  it('ignora ids vacíos o que no son texto y cae en data.url', () => {
    expect(
      rutaDeNotificacion({ productoId: '  ', ordenId: 42, url: '/(cliente)/mis-compras' })
    ).toBe('/(cliente)/mis-compras');
  });

  it('codifica los ids para que no puedan cambiar de ruta', () => {
    expect(rutaDeNotificacion({ productoId: 'a/b?c' })).toBe('/(cliente)/producto/a%2Fb%3Fc');
    expect(rutaDeNotificacion({ ordenId: 'a&b=c' })).toBe(
      '/(cliente)/seguimientos?ordenId=a%26b%3Dc'
    );
  });

  it('devuelve null sin ids ni una url interna segura', () => {
    expect(rutaDeNotificacion(undefined)).toBeNull();
    expect(rutaDeNotificacion({})).toBeNull();
    expect(rutaDeNotificacion({ url: 'https://sitio-externo.cl' })).toBeNull();
    expect(rutaDeNotificacion({ url: '/(auth)/login' })).toBeNull();
  });
});

describe('registrarTokenEnBackend', () => {
  it('registra el token contra el gateway con la plataforma actual', async () => {
    const post = jest.spyOn(httpClient, 'post').mockResolvedValue({ data: {} } as never);

    await registrarTokenEnBackend('token-fcm-1');

    expect(post).toHaveBeenCalledWith('/v1/notifications/device-token', {
      token: 'token-fcm-1',
      plataforma: Platform.OS,
    });
    post.mockRestore();
  });

  it('resuelve sin lanzar si el backend aún no tiene el endpoint', async () => {
    const post = jest.spyOn(httpClient, 'post').mockRejectedValue(new Error('404'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(registrarTokenEnBackend('token-fcm-2')).resolves.toBeUndefined();
    post.mockRestore();
    jest.restoreAllMocks();
  });
});

describe('eliminarTokenEnBackend', () => {
  it('elimina el token contra el gateway con la plataforma actual (DELETE con body)', async () => {
    const del = jest.spyOn(httpClient, 'delete').mockResolvedValue({ data: {} } as never);

    await eliminarTokenEnBackend('token-fcm-3');

    expect(del).toHaveBeenCalledWith('/v1/notifications/device-token', {
      data: { token: 'token-fcm-3', plataforma: Platform.OS },
    });
    del.mockRestore();
  });

  it('resuelve sin lanzar si el backend aún no tiene el endpoint de borrado', async () => {
    const del = jest.spyOn(httpClient, 'delete').mockRejectedValue(new Error('404'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(eliminarTokenEnBackend('token-fcm-4')).resolves.toBeUndefined();
    del.mockRestore();
    jest.restoreAllMocks();
  });
});

describe('eliminarRegistroPush', () => {
  it('borra el token en el backend y limpia el almacenamiento local', async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce('token-fcm-5');
    const del = jest.spyOn(httpClient, 'delete').mockResolvedValue({ data: {} } as never);
    const removeItem = AsyncStorage.removeItem as jest.Mock;

    await eliminarRegistroPush();

    expect(del).toHaveBeenCalledWith('/v1/notifications/device-token', {
      data: { token: 'token-fcm-5', plataforma: Platform.OS },
    });
    expect(removeItem).toHaveBeenCalledWith('@app_fcm_token');
    del.mockRestore();
    (AsyncStorage.getItem as jest.Mock).mockClear();
    removeItem.mockClear();
  });

  it('sin token guardado solo limpia el almacenamiento (sin DELETE)', async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(null);
    const del = jest.spyOn(httpClient, 'delete');
    const removeItem = AsyncStorage.removeItem as jest.Mock;

    await eliminarRegistroPush();

    expect(del).not.toHaveBeenCalled();
    expect(removeItem).toHaveBeenCalledWith('@app_fcm_token');
    del.mockRestore();
    (AsyncStorage.getItem as jest.Mock).mockClear();
    removeItem.mockClear();
  });

  it('limpia el almacenamiento aunque falle el DELETE en el backend', async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce('token-fcm-6');
    const del = jest.spyOn(httpClient, 'delete').mockRejectedValue(new Error('timeout'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const removeItem = AsyncStorage.removeItem as jest.Mock;

    await expect(eliminarRegistroPush()).resolves.toBeUndefined();

    expect(removeItem).toHaveBeenCalledWith('@app_fcm_token');
    del.mockRestore();
    jest.restoreAllMocks();
    removeItem.mockClear();
  });
});
