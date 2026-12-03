// src/__tests__/cliente-navegacion.test.tsx
//
// INT4-145: el layout del cliente tiene que ser un Stack. INT4-146: además
// monta la barra inferior. Se reemplaza expo-router por dobles de Stack y Tabs
// para afirmar cuál navegador se monta, sin levantar el router real en Jest.
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import ClienteLayout from '../app/(cliente)/_layout';

jest.mock('expo-router', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const shared = jest.requireActual('../test-utils').expoRouterMock;

  const StackBase = jest.fn(({ children }: { children?: unknown }) =>
    React.createElement(View, { testID: 'stack-cliente' }, children)
  );
  const TabsBase = jest.fn(({ children }: { children?: unknown }) =>
    React.createElement(View, { testID: 'tabs-cliente' }, children)
  );

  return {
    ...shared,
    Stack: Object.assign(StackBase, { Screen: () => null }),
    Tabs: Object.assign(TabsBase, { Screen: () => null }),
  };
});

// La barra solo pide las unidades del carrito; con el contexto real haría
// falta montar AuthProvider y el provider del carrito para una prueba de layout.
jest.mock('../context/CarritoContext', () => ({
  useCarrito: () => ({ unidades: 0 }),
}));

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

type NavigatorDoble = jest.Mock & { Screen: () => null };
const { Stack, Tabs } = jest.requireMock('expo-router') as {
  Stack: NavigatorDoble;
  Tabs: NavigatorDoble;
};

describe('layout del cliente (INT4-145)', () => {
  beforeEach(() => {
    Stack.mockClear();
    Tabs.mockClear();
  });

  it('monta un Stack, no un Tabs, y apaga el header nativo', () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(<ClienteLayout />);
    });

    expect(Stack).toHaveBeenCalledTimes(1);
    expect(Tabs).not.toHaveBeenCalled();
    expect(Stack.mock.calls[0][0].screenOptions).toEqual({ headerShown: false });
    expect(tree.root.findByProps({ testID: 'stack-cliente' })).toBeDefined();
    expect(() => tree.root.findByProps({ testID: 'tabs-cliente' })).toThrow();
    // INT4-146: la barra inferior acompaña al Stack en las pantallas de consulta.
    expect(tree.root.findByProps({ testID: 'barra-cliente' })).toBeDefined();

    act(() => tree.unmount());
  });
});
