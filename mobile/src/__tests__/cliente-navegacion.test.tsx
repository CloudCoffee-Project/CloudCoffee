// src/__tests__/cliente-navegacion.test.tsx
//
// INT4-145: el layout del cliente tiene que ser un Stack. Se reemplaza
// expo-router por dobles de Stack y Tabs para poder afirmar cuál de los dos
// navegadores se monta, sin levantar el router real dentro de Jest.
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import ClienteLayout from '../app/(cliente)/_layout';

jest.mock('expo-router', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');

  const StackBase = jest.fn(({ children }: { children?: unknown }) =>
    React.createElement(View, { testID: 'stack-cliente' }, children)
  );
  const TabsBase = jest.fn(({ children }: { children?: unknown }) =>
    React.createElement(View, { testID: 'tabs-cliente' }, children)
  );

  return {
    Stack: Object.assign(StackBase, { Screen: () => null }),
    Tabs: Object.assign(TabsBase, { Screen: () => null }),
  };
});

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

    act(() => tree.unmount());
  });
});
