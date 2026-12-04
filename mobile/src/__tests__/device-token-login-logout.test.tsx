// src/__tests__/device-token-login-logout.test.tsx
//
// INT4-143: verifica el ciclo completo del device token sin mockear la capa de
// red. Se pone un adapter de axios que imita el contrato real del
// notification-service (POST/DELETE /v1/notifications/device-token, upsert por
// token y baja idempotente) y se recorren tres momentos:
//
//   1. login → el hook de push registra el token con el Bearer de la sesión;
//   2. logout → AuthContext da de baja el token antes de limpiar los de auth;
//   3. reingreso / reinicio → el alta se repite pero el registro sigue siendo
//      uno solo, porque el backend hace upsert.
//
// Así quedan cubiertas las llamadas del cliente aunque la verificación en un
// dispositivo físico dependa de un development build con FCM/APNs.

import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { Text as RNText } from 'react-native';
import { useEffect } from 'react';
import type { ReactElement } from 'react';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { AuthProvider, useAuth } from '../context/AuthContext';
import { useNotificacionesPush } from '../hooks/useNotificacionesPush';
import { DEVICE_TOKEN_ENDPOINT, eliminarRegistroPush } from '../services/notificacionesPush';
import { httpClient } from '../services/httpClient';

jest.mock('expo-secure-store', () => jest.requireActual('../test-utils').crearMockSecureStore());
jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  getDevicePushTokenAsync: jest.fn(async () => ({
    data: 'device-token-1',
    type: 'android',
  })),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  clearLastNotificationResponseAsync: jest.fn(async () => undefined),
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  AndroidImportance: { HIGH: 6, MAX: 7 },
  IosAuthorizationStatus: { PROVISIONAL: 1, AUTHORIZED: 2 },
}));

const secureStore = jest.requireMock('expo-secure-store') as { __reset: () => void };
const almacenLocal = new Map<string, string>();

// Par del backend simulado: lo que hay registrado (por token) y el log de
// llamadas, para poder afirmar el orden y el Bearer con el que viajaron.
const dispositivos = new Set<string>();
const llamadas: {
  metodo: string;
  ruta: string;
  cuerpo: Record<string, unknown>;
  bearer: string | null;
}[] = [];

function cuerpoDe(config: InternalAxiosRequestConfig): Record<string, unknown> {
  const data = config.data;
  if (typeof data === 'string' && data.length > 0) {
    return JSON.parse(data) as Record<string, unknown>;
  }
  return (data ?? {}) as Record<string, unknown>;
}

function bearerDe(config: InternalAxiosRequestConfig): string | null {
  const valor = (config.headers?.get?.('Authorization') as string | undefined) ?? null;
  return valor?.startsWith('Bearer ') ? 'Bearer' : valor;
}

const adapter: AxiosAdapter = async (config) => {
  const metodo = config.method?.toUpperCase() ?? '';
  const ruta = config.url ?? '';
  const cuerpo = cuerpoDe(config);
  const bearer = bearerDe(config);

  if (ruta === DEVICE_TOKEN_ENDPOINT && metodo === 'POST') {
    llamadas.push({ metodo, ruta, cuerpo, bearer });
    dispositivos.add(String(cuerpo.token));
    return { data: null, status: 204, statusText: '', headers: {}, config };
  }

  if (ruta === DEVICE_TOKEN_ENDPOINT && metodo === 'DELETE') {
    llamadas.push({ metodo, ruta, cuerpo, bearer });
    dispositivos.delete(String(cuerpo.token));
    return { data: null, status: 204, statusText: '', headers: {}, config };
  }

  if (ruta === '/v1/auth/logout' && metodo === 'POST') {
    llamadas.push({ metodo, ruta, cuerpo, bearer });
    return { data: null, status: 204, statusText: '', headers: {}, config };
  }

  return { data: null, status: 404, statusText: '', headers: {}, config };
};

function jwt(): string {
  const payload = {
    sub: '9a1f2c3d-0000-4000-8000-000000000001',
    role: 'CLIENTE',
    exp: Math.floor(Date.now() / 1000) + 900,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const base64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `header.${base64}.firma`;
}

function tokens() {
  return { accessToken: jwt(), refreshToken: 'refresh-1' };
}

type Acciones = {
  iniciar: () => Promise<void>;
  cerrar: () => Promise<void>;
};

let acciones: Acciones | null = null;

function Sonda(): ReactElement {
  const { sesion, bootstrapping, iniciarSesion, cerrarSesion } = useAuth();
  // Es el mismo enganche que el root layout: registrar solo con sesión activa.
  useNotificacionesPush(undefined, Boolean(sesion));

  useEffect(() => {
    acciones = {
      iniciar: async () => {
        await iniciarSesion(tokens());
      },
      cerrar: cerrarSesion,
    };
  }, [iniciarSesion, cerrarSesion]);

  return (
    <RNText testID="sesion">
      {bootstrapping ? 'arrancando' : sesion ? 'con-sesion' : 'sin-sesion'}
    </RNText>
  );
}

async function montar(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <AuthProvider>
        <Sonda />
      </AuthProvider>
    );
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  return tree;
}

async function esperarEfectos(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function iniciar(): Promise<void> {
  await act(async () => {
    await acciones!.iniciar();
  });
  await esperarEfectos();
}

async function cerrar(): Promise<void> {
  await act(async () => {
    await acciones!.cerrar();
  });
  await esperarEfectos();
}

describe('Device token en login y logout (INT4-143)', () => {
  let adapterOriginal: typeof httpClient.defaults.adapter;

  beforeEach(async () => {
    adapterOriginal = httpClient.defaults.adapter;
    httpClient.defaults.adapter = adapter as AxiosAdapter;
    llamadas.length = 0;
    dispositivos.clear();
    almacenLocal.clear();
    secureStore.__reset();
    acciones = null;

    (AsyncStorage.getItem as jest.Mock).mockImplementation(
      async (clave: string) => almacenLocal.get(clave) ?? null
    );
    (AsyncStorage.setItem as jest.Mock).mockImplementation(async (clave: string, valor: string) => {
      almacenLocal.set(clave, valor);
    });
    (AsyncStorage.removeItem as jest.Mock).mockImplementation(async (clave: string) => {
      almacenLocal.delete(clave);
    });

    await eliminarRegistroPush();
  });

  afterEach(() => {
    httpClient.defaults.adapter = adapterOriginal;
  });

  it('registra el token al iniciar sesión y lo elimina al cerrar', async () => {
    const tree = await montar();

    await iniciar();

    const alta = llamadas.find(
      (llamada) => llamada.metodo === 'POST' && llamada.ruta === DEVICE_TOKEN_ENDPOINT
    );
    expect(alta).toBeDefined();
    expect(alta?.bearer).toBe('Bearer');
    expect(alta?.cuerpo).toEqual({
      token: 'device-token-1',
      plataforma: expect.stringMatching(/^(android|ios)$/),
      tipoToken: expect.stringMatching(/^(FCM|APNS)$/),
    });
    expect(dispositivos.has('device-token-1')).toBe(true);
    expect(almacenLocal.get('@app_fcm_token')).toBe('device-token-1');

    await cerrar();

    const baja = llamadas.find(
      (llamada) => llamada.metodo === 'DELETE' && llamada.ruta === DEVICE_TOKEN_ENDPOINT
    );
    expect(baja).toBeDefined();
    expect(baja?.bearer).toBe('Bearer');
    expect(dispositivos.has('device-token-1')).toBe(false);
    expect(almacenLocal.get('@app_fcm_token')).toBeUndefined();
    // Ambas llamadas viajan antes de clearTokens(): el logout necesita el
    // refreshToken y el DELETE del push necesita el Bearer vigente. El orden
    // implementado es auth/logout → device-token (auth-context les da el mismo
    // tratamiento de "mejor esfuerzo").
    expect(llamadas.findIndex((l) => l.ruta === '/v1/auth/logout')).toBeLessThan(
      llamadas.findIndex((l) => l.ruta === DEVICE_TOKEN_ENDPOINT && l.metodo === 'DELETE')
    );

    act(() => tree.unmount());
  }, 20000);

  it('al volver a entrar vuelve a registrar el mismo token sin duplicarlo', async () => {
    const tree = await montar();

    await iniciar();
    await cerrar();
    await iniciar();

    const altas = llamadas.filter((l) => l.metodo === 'POST' && l.ruta === DEVICE_TOKEN_ENDPOINT);
    expect(altas).toHaveLength(2);
    expect(dispositivos.size).toBe(1);
    expect(dispositivos.has('device-token-1')).toBe(true);
    expect(almacenLocal.get('@app_fcm_token')).toBe('device-token-1');

    act(() => tree.unmount());
  }, 20000);

  it('reabrir la app con la sesión guardada no crea un segundo registro', async () => {
    const primera = await montar();
    await iniciar();
    expect(dispositivos.size).toBe(1);
    act(() => primera.unmount());

    const segunda = await montar();
    await esperarEfectos();

    const altas = llamadas.filter((l) => l.metodo === 'POST' && l.ruta === DEVICE_TOKEN_ENDPOINT);
    // El cliente puede deduplicar por estado en memoria; lo importante es que
    // el backend no termine con un segundo registro del mismo dispositivo.
    expect(altas.length).toBeGreaterThanOrEqual(1);
    expect(dispositivos.size).toBe(1);
    expect(almacenLocal.get('@app_fcm_token')).toBe('device-token-1');

    act(() => segunda.unmount());
  }, 20000);
});
