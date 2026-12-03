// src/__tests__/cliente-barra-navegacion.test.tsx
//
// INT4-146: barra inferior del cliente. Cubre que muestre las seis secciones,
// que navegue con `router.navigate` (sin apilar la misma pantalla), que marque
// la sección activa, que muestre el badge con las unidades del carrito y que se
// oculte en los flujos de compra (checkout, pago, campus, QR).
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { usePathname } from 'expo-router';

import {
  BarraNavegacionCliente,
  barraVisibleEn,
} from '../components/cliente/BarraNavegacionCliente';
import { limpiarRouter, pulsar, routerMock, textoDe } from '../test-utils';

const mockUseCarrito = jest.fn();

// La barra solo consume las unidades del carrito: no necesita el provider real.
jest.mock('../context/CarritoContext', () => ({
  useCarrito: () => mockUseCarrito(),
}));

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

const mockUsePathname = usePathname as unknown as jest.Mock;

let arbol: ReactTestRenderer | null = null;

async function renderBarra(pathname: string): Promise<ReactTestRenderer> {
  mockUsePathname.mockReturnValue(pathname);
  await act(async () => {
    arbol = create(<BarraNavegacionCliente />);
  });
  return arbol as ReactTestRenderer;
}

beforeEach(() => {
  limpiarRouter();
  mockUseCarrito.mockReset();
  mockUseCarrito.mockReturnValue({ unidades: 0 });
  mockUsePathname.mockReset();
  mockUsePathname.mockReturnValue('/');
});

afterEach(() => {
  if (arbol !== null) {
    act(() => arbol?.unmount());
    arbol = null;
  }
});

describe('barraVisibleEn', () => {
  it('se muestra en las pantallas de navegación principal', () => {
    for (const ruta of [
      '/',
      '/producto/abc',
      '/carrito',
      '/mis-compras',
      '/notificaciones',
      '/mis-seguimientos',
      '/perfil',
    ]) {
      expect(barraVisibleEn(ruta)).toBe(true);
    }
  });

  it('se oculta en los flujos de compra y configuración', () => {
    for (const ruta of [
      '/checkout',
      '/campus',
      '/qr-retiro',
      '/resultado-pago',
      '/pago/retorno',
      '/orden/1',
      '/cambiar-contrasena',
      '/seguimientos',
    ]) {
      expect(barraVisibleEn(ruta)).toBe(false);
    }
  });
});

describe('BarraNavegacionCliente', () => {
  it('muestra las seis secciones en el orden esperado', async () => {
    const tree = await renderBarra('/');

    expect(tree.root.findByProps({ testID: 'barra-cliente' })).toBeDefined();
    for (const testID of [
      'barra-cliente-catalogo',
      'barra-cliente-carrito',
      'barra-cliente-mis-compras',
      'barra-cliente-notificaciones',
      'barra-cliente-mis-seguimientos',
      'barra-cliente-perfil',
    ]) {
      expect(tree.root.findByProps({ testID })).toBeDefined();
    }
  });

  it('navega a la sección tocada con navigate', async () => {
    const tree = await renderBarra('/');

    await pulsar(tree, 'barra-cliente-carrito');

    expect(routerMock.navigate).toHaveBeenCalledWith('/(cliente)/carrito');
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('marca como activa la sección del pathname actual', async () => {
    const tree = await renderBarra('/carrito');

    expect(
      tree.root.findByProps({ testID: 'barra-cliente-carrito' }).props.accessibilityState
    ).toEqual({ selected: true });
    expect(
      tree.root.findByProps({ testID: 'barra-cliente-catalogo' }).props.accessibilityState
    ).toEqual({ selected: false });
  });

  it('no navega al tocar la sección que ya está abierta', async () => {
    const tree = await renderBarra('/perfil');

    await pulsar(tree, 'barra-cliente-perfil');

    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('muestra el badge con las unidades del carrito', async () => {
    mockUseCarrito.mockReturnValue({ unidades: 3 });

    const tree = await renderBarra('/');

    expect(textoDe(tree.root.findByProps({ testID: 'barra-cliente-carrito-badge' }))).toBe('3');
  });

  it('no muestra el badge con el carrito vacío', async () => {
    const tree = await renderBarra('/');

    expect(() => tree.root.findByProps({ testID: 'barra-cliente-carrito-badge' })).toThrow();
  });

  it('se oculta en checkout, pago y campus', async () => {
    for (const ruta of ['/checkout', '/qr-retiro', '/campus']) {
      if (arbol !== null) {
        act(() => arbol?.unmount());
        arbol = null;
      }
      const tree = await renderBarra(ruta);
      expect(tree.toJSON()).toBeNull();
    }
  });

  it('considera activo Catálogo en el detalle de producto', async () => {
    const tree = await renderBarra('/producto/abc');

    expect(
      tree.root.findByProps({ testID: 'barra-cliente-catalogo' }).props.accessibilityState
    ).toEqual({ selected: true });
  });
});
