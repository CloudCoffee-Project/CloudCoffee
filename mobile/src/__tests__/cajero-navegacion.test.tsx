// src/__tests__/cajero-navegacion.test.tsx
//
// INT4-146: espejo del test de navegación del cliente. El cajero deja de usar
// una barra inferior (<Tabs>) y pasa a <Stack>; la raíz ofrece accesos
// explícitos y las pantallas secundarias tienen un "volver" visible.
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import CajeroLayout from '../app/(cajero)/_layout';
import PedidosEntrantesScreen from '../app/(cajero)/index';
import BotonVolverCajero from '../components/cajero/BotonVolverCajero';
import { fetchPedidosEntrantes } from '../services/ordenes';
import { getAccessToken } from '../services/httpClient';
import {
  buscar,
  limpiarRouter,
  renderizar,
  renderizarAsentado,
  routerMock,
  textoDe,
} from '../test-utils';

// Un solo doble de expo-router para las tres piezas: los navegadores (para
// afirmar Stack vs Tabs) y el router/hooks que usan las pantallas.
jest.mock('expo-router', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const base = jest.requireActual('../test-utils').expoRouterMock;

  const StackBase = jest.fn(({ children }: { children?: unknown }) =>
    React.createElement(View, { testID: 'stack-cajero' }, children)
  );
  const TabsBase = jest.fn(({ children }: { children?: unknown }) =>
    React.createElement(View, { testID: 'tabs-cajero' }, children)
  );

  return {
    ...base,
    Stack: Object.assign(StackBase, { Screen: () => null }),
    Tabs: Object.assign(TabsBase, { Screen: () => null }),
  };
});

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

jest.mock('../services/ordenes', () => ({
  fetchPedidosEntrantes: jest.fn(),
}));

jest.mock('../services/httpClient', () => {
  const actual = jest.requireActual('../services/httpClient');
  return { ...actual, getAccessToken: jest.fn() };
});

jest.mock('../hooks/useOrdenEstado', () => ({
  useOrdenEstado: jest.fn(() => null),
}));

jest.mock('../context/AuthContext', () => ({
  useAuth: jest.fn(() => ({ sesion: { cafeteriaId: 'caf-1' } })),
}));

jest.mock('../services/websocket', () => ({
  subscribeToTopic: jest.fn(() => jest.fn()),
  topicCafeteriaOrdenes: jest.fn((id: string) => `/topic/cafeteria/${id}/ordenes`),
}));

type NavigatorDoble = jest.Mock & { Screen: () => null };
const { Stack, Tabs } = jest.requireMock('expo-router') as {
  Stack: NavigatorDoble;
  Tabs: NavigatorDoble;
};
const mockFetchPedidos = fetchPedidosEntrantes as unknown as jest.Mock;
const mockGetAccessToken = getAccessToken as unknown as jest.Mock;

/**
 * `Pressable` de RN 0.86 es un memo: el `testID` puede caer tanto en el nodo
 * con `onPress` como en el host interno. Se busca el que sí es pulsable.
 */
async function pulsarBoton(tree: ReactTestRenderer, testID: string): Promise<void> {
  const nodo = tree.root
    .findAllByProps({ testID })
    .find((candidato) => typeof candidato.props.onPress === 'function');
  if (!nodo) {
    throw new Error(`No se encontró un botón pulsable con testID "${testID}"`);
  }
  await act(async () => {
    await nodo.props.onPress();
  });
}

describe('navegación del cajero (INT4-146)', () => {
  beforeEach(() => {
    Stack.mockClear();
    Tabs.mockClear();
    limpiarRouter();
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockReset();
    mockFetchPedidos.mockResolvedValue([]);
  });

  it('monta un Stack, no un Tabs, y apaga el header nativo', () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(<CajeroLayout />);
    });

    expect(Stack).toHaveBeenCalledTimes(1);
    expect(Tabs).not.toHaveBeenCalled();
    expect(Stack.mock.calls[0][0].screenOptions).toEqual({ headerShown: false });
    expect(tree.root.findByProps({ testID: 'stack-cajero' })).toBeDefined();
    expect(tree.root.findByProps({ testID: 'barra-cajero' })).toBeDefined();
    expect(() => tree.root.findByProps({ testID: 'tabs-cajero' })).toThrow();

    act(() => tree.unmount());
  });

  it('la pantalla raíz no dibuja barra superior de acciones y reserva área inferior', async () => {
    const tree = await renderizarAsentado(<PedidosEntrantesScreen />);

    expect(() => buscar(tree, 'cajero-acciones')).toThrow();
    for (const testID of [
      'cajero-ir-escaner',
      'cajero-ir-stock',
      'cajero-ir-no-retirados',
      'cajero-ir-perfil',
    ]) {
      expect(() => buscar(tree, testID)).toThrow();
    }

    // Con SafeAreaView la raíz reserva también el area inferior: el contenido
    // no queda tapado por la barra de gestos del celular.
    const conAreaInferior = tree.root.findAll(
      (nodo) => Array.isArray(nodo.props?.edges) && nodo.props.edges.includes('bottom')
    );
    expect(conAreaInferior.length).toBeGreaterThan(0);

    act(() => tree.unmount());
  });

  it('el botón volver usa router.back y admite una acción propia', async () => {
    const porDefecto = await renderizar(<BotonVolverCajero testID="volver-cajero" />);
    expect(textoDe(buscar(porDefecto, 'volver-cajero'))).toContain('Volver');
    await pulsarBoton(porDefecto, 'volver-cajero');
    expect(routerMock.back).toHaveBeenCalledTimes(1);

    const propio = jest.fn();
    const personalizado = await renderizar(
      <BotonVolverCajero
        texto="← Volver al escáner"
        testID="volver-escaner-cajero"
        onPress={propio}
      />
    );
    expect(textoDe(buscar(personalizado, 'volver-escaner-cajero'))).toContain('Volver al escáner');
    await pulsarBoton(personalizado, 'volver-escaner-cajero');
    expect(propio).toHaveBeenCalledTimes(1);
    expect(routerMock.back).toHaveBeenCalledTimes(1);

    act(() => porDefecto.unmount());
    act(() => personalizado.unmount());
  });
});
