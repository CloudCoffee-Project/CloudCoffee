// src/__tests__/int4-140-boton-seguir.test.tsx
// INT4-140: pruebas del botón "Seguir" del detalle de producto agotado.
// Se escriben primero: cubren que el control aparezca solo con stock cero,
// que el alta cree el seguimiento puntual de esa cafetería, que el botón pase
// a "Siguiendo", que deshacerlo borre el seguimiento y que un fallo del
// backend se muestre con el mensaje normalizado (problem+json).
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';

import DetalleProductoScreen from '../app/(cliente)/producto/[id]';
import { leerCampusSeleccionado, listarCategorias, obtenerProducto } from '../services/catalog';
import {
  crearSeguimiento,
  eliminarSeguimiento,
  listarSeguimientos,
} from '../services/seguimientos';
import { CarritoProvider } from '../context/CarritoContext';
import { limpiarRouter, textoDe } from '../test-utils';
import type { Campus, Categoria, Oferta, Producto, Seguimiento } from '../types/domain';

jest.mock('../context/AuthContext', () => ({
  useAuth: jest.fn(() => ({
    sesion: { userId: 'user-1', rol: 'cliente', cafeteriaId: null, exp: 0 },
    bootstrapping: false,
    iniciarSesion: jest.fn(),
    cerrarSesion: jest.fn(),
  })),
}));

jest.mock('../services/catalog', () => ({
  ...jest.requireActual('../services/catalog'),
  leerCampusSeleccionado: jest.fn(),
  listarCategorias: jest.fn(),
  obtenerProducto: jest.fn(),
}));

jest.mock('../services/seguimientos', () => ({
  crearSeguimiento: jest.fn(),
  eliminarSeguimiento: jest.fn(),
  listarSeguimientos: jest.fn(),
}));

jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

const mockLeerCampus = leerCampusSeleccionado as unknown as jest.Mock;
const mockListarCategorias = listarCategorias as unknown as jest.Mock;
const mockObtenerProducto = obtenerProducto as unknown as jest.Mock;
const mockUseFocusEffect = useFocusEffect as unknown as jest.Mock;
const mockParams = useLocalSearchParams as unknown as jest.Mock;
const mockCrearSeguimiento = crearSeguimiento as unknown as jest.Mock;
const mockEliminarSeguimiento = eliminarSeguimiento as unknown as jest.Mock;
const mockListarSeguimientos = listarSeguimientos as unknown as jest.Mock;

const campus: Campus = {
  id: 'campus-1',
  nombre: 'Campus San Francisco',
  direccion: 'Manuel Montt 056, Temuco',
};

const categorias: Categoria[] = [{ id: 'cat-bebidas', nombre: 'Bebidas' }];

function oferta(over: Partial<Oferta> = {}): Oferta {
  return {
    ofertaId: 'of-central',
    cafeteriaId: 'cafe-central',
    cafeteriaNombre: 'Cafetería Central',
    precio: 1800,
    stock: 4,
    disponible: true,
    ...over,
  };
}

function ofertaAgotada(over: Partial<Oferta> = {}): Oferta {
  return oferta({
    ofertaId: 'of-agotada',
    cafeteriaId: 'cafe-agotada',
    cafeteriaNombre: 'Cafetería Agotada',
    stock: 0,
    disponible: false,
    ...over,
  });
}

function producto(offers: Oferta[]): Producto {
  return {
    id: 'prod-1',
    nombre: 'Café Americano 12oz',
    descripcion: 'Espresso doble con agua caliente.',
    categoriaId: 'cat-bebidas',
    imagenUrl: null,
    offers,
  };
}

function seguimiento(over: Partial<Seguimiento> = {}): Seguimiento {
  return {
    id: 'seg-1',
    productoId: 'prod-1',
    productoNombre: 'Café Americano 12oz',
    cafeteriaId: 'cafe-agotada',
    cafeteriaNombre: 'Cafetería Agotada',
    ...over,
  };
}

let arbolActual: ReactTestRenderer | null = null;

async function renderDetalle(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <CarritoProvider>
        <DetalleProductoScreen />
      </CarritoProvider>
    );
  });
  arbolActual = tree;

  const llamadas = mockUseFocusEffect.mock.calls;
  await act(async () => {
    llamadas[llamadas.length - 1][0]();
  });

  return tree;
}

function botonSeguir(tree: ReactTestRenderer, ofertaId = 'of-agotada'): ReactTestInstance {
  return tree.root.findByProps({ testID: `producto-detalle-seguir-${ofertaId}` });
}

beforeEach(() => {
  mockLeerCampus.mockReset();
  mockListarCategorias.mockReset();
  mockObtenerProducto.mockReset();
  mockUseFocusEffect.mockReset();
  mockParams.mockReset();
  mockCrearSeguimiento.mockReset();
  mockEliminarSeguimiento.mockReset();
  mockListarSeguimientos.mockReset();
  limpiarRouter();

  mockParams.mockReturnValue({ id: 'prod-1' });
  mockLeerCampus.mockResolvedValue(campus);
  mockListarCategorias.mockResolvedValue(categorias);
  mockObtenerProducto.mockResolvedValue(producto([oferta()]));
  mockListarSeguimientos.mockResolvedValue([]);
  mockCrearSeguimiento.mockResolvedValue(seguimiento());
  mockEliminarSeguimiento.mockResolvedValue(undefined);
});

afterEach(() => {
  if (arbolActual !== null) {
    act(() => arbolActual?.unmount());
    arbolActual = null;
  }
});

describe('botón Seguir del producto agotado (INT4-140)', () => {
  it('aparece solo en la oferta con stock cero', async () => {
    mockObtenerProducto.mockResolvedValue(producto([ofertaAgotada(), oferta()]));

    const tree = await renderDetalle();

    expect(textoDe(botonSeguir(tree))).toBe('Seguir');
    expect(tree.root.findAllByProps({ testID: 'producto-detalle-seguir-of-central' })).toHaveLength(
      0
    );
  });

  it('crea el seguimiento de esa cafetería al pulsarlo', async () => {
    mockObtenerProducto.mockResolvedValue(producto([ofertaAgotada()]));

    const tree = await renderDetalle();
    await act(async () => {
      botonSeguir(tree).props.onPress();
    });

    expect(mockCrearSeguimiento).toHaveBeenCalledTimes(1);
    expect(mockCrearSeguimiento).toHaveBeenCalledWith('prod-1', 'cafe-agotada');
  });

  it('pasa a "Siguiendo" cuando el backend confirma el alta', async () => {
    mockObtenerProducto.mockResolvedValue(producto([ofertaAgotada()]));

    const tree = await renderDetalle();
    await act(async () => {
      botonSeguir(tree).props.onPress();
    });

    expect(textoDe(botonSeguir(tree))).toBe('Siguiendo');
  });

  it('deshace el seguimiento y vuelve a "Seguir"', async () => {
    mockListarSeguimientos.mockResolvedValue([seguimiento()]);
    mockObtenerProducto.mockResolvedValue(producto([ofertaAgotada()]));

    const tree = await renderDetalle();
    expect(textoDe(botonSeguir(tree))).toBe('Siguiendo');

    await act(async () => {
      botonSeguir(tree).props.onPress();
    });

    expect(mockEliminarSeguimiento).toHaveBeenCalledTimes(1);
    expect(mockEliminarSeguimiento).toHaveBeenCalledWith('seg-1');
    expect(mockCrearSeguimiento).not.toHaveBeenCalled();
    expect(textoDe(botonSeguir(tree))).toBe('Seguir');
  });

  it('muestra el error del backend normalizado y no cambia el botón', async () => {
    mockCrearSeguimiento.mockRejectedValue({
      isAxiosError: true,
      message: 'Request failed with status code 409',
      response: {
        status: 409,
        data: {
          type: 'about:blank',
          title: 'Conflicto',
          status: 409,
          detail: 'Ese producto ya está en tu lista de seguimientos.',
        },
      },
    });
    mockObtenerProducto.mockResolvedValue(producto([ofertaAgotada()]));

    const tree = await renderDetalle();
    await act(async () => {
      botonSeguir(tree).props.onPress();
    });

    const error = tree.root.findByProps({ testID: 'producto-detalle-seguir-error' });
    expect(textoDe(error)).toBe('Ese producto ya está en tu lista de seguimientos.');
    expect(textoDe(error)).not.toContain('Request failed with status code');
    expect(textoDe(botonSeguir(tree))).toBe('Seguir');
  });
});
