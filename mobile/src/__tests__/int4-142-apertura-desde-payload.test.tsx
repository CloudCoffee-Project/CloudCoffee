// src/__tests__/int4-142-apertura-desde-payload.test.tsx
//
// INT4-142: aceptación de la apertura de la app desde el payload de una
// notificación push. Se monta el RootLayout real (el que conecta el hook de
// push con el router) y se simula el toque de una notificación para comprobar
// que:
//   1. con productoId se abre el detalle del producto;
//   2. con ordenId se abre el seguimiento en vivo de la orden;
//   3. sin datos no se navega y la app sigue funcionando.
//
// A diferencia de useNotificacionesPush.test.tsx (que prueba el hook aislado),
// acá se valida el recorrido completo: payload → ruta → router.push.

import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import * as Notifications from 'expo-notifications';
import type { Notification, NotificationResponse } from 'expo-notifications';

import RootLayout from '../app/_layout';
import { agregarNotificacion } from '../services/historialNotificaciones';

jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

// expo-notifications usa módulos nativos: se mockea la superficie que consume
// el hook y se capturan las respuestas simuladas desde cada test.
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
  IosAuthorizationStatus: { PROVISIONAL: 1, AUTHORIZED: 2 },
}));

jest.mock('expo-router', () => {
  const router = { replace: jest.fn(), push: jest.fn(), back: jest.fn() };
  return {
    Slot: () => null,
    useRouter: () => router,
    useSegments: jest.fn(() => ['(cliente)']),
    __router: router,
  };
});

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('../test-utils').safeAreaContextMock,
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// La sesión se controla desde el test: el layout solo navega si hay sesión.
const mockUseAuth = jest.fn();
jest.mock('../context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('../context/CarritoContext', () => ({
  CarritoProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// Pantallas, banner y servicios vecinos que no forman parte de la apertura.
jest.mock('../hooks/useNotificacionesStock', () => ({
  useNotificacionesStock: () => ({ ultimaNotificacion: null }),
}));

jest.mock('../hooks/useCafeteriaActual', () => ({
  useCafeteriaActual: () => null,
}));

jest.mock('../components/BannerNotificacionPush', () => () => null);

jest.mock('../services/catalog', () => ({
  ...jest.requireActual('../services/catalog'),
  leerCampusSeleccionado: jest.fn(async () => ({
    id: 'campus-1',
    nombre: 'Campus San Francisco',
    direccion: 'Manuel Montt 056, Temuco',
  })),
}));

jest.mock('../services/websocket', () => ({
  connectWebSocket: jest.fn(),
  disconnectWebSocket: jest.fn(),
}));

// El registro del dispositivo no es parte de esta tarea: se evita la llamada de
// red, pero se conservan reales la resolución de ruta y los listeners de push.
jest.mock('../services/notificacionesPush', () => {
  const actual = jest.requireActual('../services/notificacionesPush');
  return {
    ...actual,
    registrarPush: jest.fn(async () => ({ permiso: true, token: 'token-fcm', mensaje: null })),
  };
});

jest.mock('../services/historialNotificaciones', () => {
  const actual = jest.requireActual('../services/historialNotificaciones');
  return { ...actual, agregarNotificacion: jest.fn(async () => []) };
});

const DEFAULT_ACTION = 'expo.modules.notifications.actions.DEFAULT';
const mockAgregar = agregarNotificacion as unknown as jest.Mock;
const mockUltimaRespuesta = Notifications.getLastNotificationResponseAsync as unknown as jest.Mock;
const router = (
  jest.requireMock('expo-router') as { __router: { push: jest.Mock; replace: jest.Mock } }
).__router;

const arboles: ReactTestRenderer[] = [];

function notificacion(id: string, data?: Record<string, unknown>): Notification {
  return {
    date: 1_700_000_000_000,
    request: {
      identifier: id,
      content: {
        title: 'CloudCoffee',
        body: 'Toca para abrir',
        data,
      },
    },
  } as unknown as Notification;
}

function respuestaDe(n: Notification): NotificationResponse {
  return { actionIdentifier: DEFAULT_ACTION, notification: n } as unknown as NotificationResponse;
}

// Simula el arranque en frío: la app se abre tocando la notificación y el
// sistema entrega esa respuesta al hook de push.
async function abrirDesdeNotificacion(n: Notification): Promise<ReactTestRenderer> {
  mockUltimaRespuesta.mockResolvedValue(respuestaDe(n));

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<RootLayout />);
  });
  arboles.push(tree);
  return tree;
}

beforeEach(() => {
  mockAgregar.mockClear();
  router.push.mockClear();
  router.replace.mockClear();
  mockUltimaRespuesta.mockReset();
  mockUltimaRespuesta.mockResolvedValue(null);

  mockUseAuth.mockReturnValue({
    sesion: {
      userId: 'cliente-1',
      rol: 'cliente',
      cafeteriaId: null,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    bootstrapping: false,
  });
});

afterEach(async () => {
  await act(async () => {
    arboles.splice(0).forEach((tree) => tree.unmount());
  });
});

describe('INT4-142 · apertura desde el payload', () => {
  it('con productoId abre el detalle del producto y guarda la ruta en la bandeja', async () => {
    await abrirDesdeNotificacion(
      notificacion('n-producto', {
        productoId: 'producto-1',
        url: '/(cliente)/mis-compras',
      })
    );

    expect(router.push).toHaveBeenCalledWith('/(cliente)/producto/producto-1');
    expect(mockAgregar).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'n-producto',
        leida: true,
        url: '/(cliente)/producto/producto-1',
      })
    );
  });

  it('con ordenId abre el seguimiento en vivo de la orden', async () => {
    await abrirDesdeNotificacion(
      notificacion('n-orden', {
        ordenId: 'orden-9',
        url: '/(cliente)/orden/orden-9',
      })
    );

    expect(router.push).toHaveBeenCalledWith('/(cliente)/seguimientos?ordenId=orden-9');
    expect(mockAgregar).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'n-orden',
        leida: true,
        url: '/(cliente)/seguimientos?ordenId=orden-9',
      })
    );
  });

  it('sin datos no navega, no pierde la notificación y la app sigue en pie', async () => {
    const tree = await abrirDesdeNotificacion(notificacion('n-sin-datos'));

    expect(router.push).not.toHaveBeenCalled();
    expect(mockAgregar).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'n-sin-datos', leida: true, url: null })
    );
    // El layout quedó montado y visible: no hubo excepción durante la apertura.
    expect(tree.root).toBeTruthy();
  });

  it('con un payload vacío tampoco se rompe ni navega', async () => {
    const tree = await abrirDesdeNotificacion(notificacion('n-payload-vacio', {}));

    expect(router.push).not.toHaveBeenCalled();
    expect(mockAgregar).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'n-payload-vacio', leida: true, url: null })
    );
    expect(tree.root).toBeTruthy();
  });
});
