// src/__tests__/cajero-pedidos.test.tsx
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { FlatList } from 'react-native';

import PedidosEntrantesScreen, {
  buscarOrdenPorCodigo,
  mensajeErrorMarcarListo,
  mensajeErrorPedidos,
} from '../app/(cajero)/index';
import { fetchPedidosEntrantes, marcarOrdenListaParaRetiro } from '../services/ordenes';
import { ApiError, getAccessToken } from '../services/httpClient';
import { useOrdenEstado } from '../hooks/useOrdenEstado';
import { limpiarRouter, pulsarPorTexto, routerMock, textoDe } from '../test-utils';
import type { Orden } from '../types/domain';

jest.mock('expo-router', () => {
  const base = jest.requireActual('../test-utils').expoRouterMock;
  const React = jest.requireActual('react');
  return {
    ...base,
    useFocusEffect: (effect: () => void) => {
      React.useEffect(() => {
        effect();
      }, [effect]);
    },
  };
});

jest.mock('../services/ordenes', () => ({
  fetchPedidosEntrantes: jest.fn(),
  marcarOrdenListaParaRetiro: jest.fn(),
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

const mockGetAccessToken = getAccessToken as unknown as jest.Mock;
const mockFetchPedidos = fetchPedidosEntrantes as unknown as jest.Mock;
const mockMarcarListo = marcarOrdenListaParaRetiro as unknown as jest.Mock;

const ordenesMock: Orden[] = [
  {
    ordenId: 'o-1',
    codigoOrden: 'CC-9801',
    cafeteriaId: 'c-1',
    cafeteriaNombre: 'Cafetería Central',
    clienteNombre: 'Ignacio Soto',
    estado: 'pagado',
    montoTotal: 4300,
    items: [
      {
        ordenItemId: 'itm-1',
        productoNombre: 'Café Americano 12oz',
        cantidad: 1,
        precioUnitario: 1800,
      },
      {
        ordenItemId: 'itm-2',
        productoNombre: 'Croissant Jamón y Queso',
        cantidad: 1,
        precioUnitario: 2500,
      },
    ],
  },
  {
    ordenId: 'o-2',
    codigoOrden: 'CC-9802',
    cafeteriaId: 'c-1',
    cafeteriaNombre: 'Cafetería Central',
    clienteNombre: 'Camila Vergara',
    estado: 'entregado',
    montoTotal: 4000,
    items: [
      {
        ordenItemId: 'itm-3',
        productoNombre: 'Jugo Natural Naranja 300ml',
        cantidad: 2,
        precioUnitario: 2000,
      },
    ],
  },
];

// Cubre los valores del union EstadoOrden para probar los filtros básicos
// "Activos" (pagado, listo_para_retiro) y "No retirados". Las órdenes aún no
// pagadas (revision_requerida / pendiente_pago) no entran a la cola del cajero.
const ordenesFiltrosMock: Orden[] = [
  ...ordenesMock,
  {
    ordenId: 'o-3',
    codigoOrden: 'CC-9803',
    cafeteriaId: 'c-1',
    cafeteriaNombre: 'Cafetería Central',
    clienteNombre: 'Diego Morales',
    estado: 'no_retirado_pendiente_revision',
    montoTotal: 2500,
    items: [
      {
        ordenItemId: 'itm-4',
        productoNombre: 'Muffin Chocolate',
        cantidad: 2,
        precioUnitario: 1250,
      },
    ],
  },
  {
    ordenId: 'o-4',
    codigoOrden: 'CC-9804',
    cafeteriaId: 'c-1',
    cafeteriaNombre: 'Cafetería Central',
    clienteNombre: 'Ana Pérez',
    estado: 'no_retirado_final',
    montoTotal: 2000,
    items: [
      {
        ordenItemId: 'itm-5',
        productoNombre: 'Jugo Natural Naranja 300ml',
        cantidad: 1,
        precioUnitario: 2000,
      },
    ],
  },
  {
    ordenId: 'o-5',
    codigoOrden: 'CC-9805',
    cafeteriaId: 'c-1',
    cafeteriaNombre: 'Cafetería Central',
    clienteNombre: 'Luis Torres',
    estado: 'pendiente_pago',
    montoTotal: 1800,
    items: [
      {
        ordenItemId: 'itm-6',
        productoNombre: 'Café Americano 12oz',
        cantidad: 1,
        precioUnitario: 1800,
      },
    ],
  },
  {
    ordenId: 'o-6',
    codigoOrden: 'CC-9806',
    cafeteriaId: 'c-1',
    cafeteriaNombre: 'Cafetería Central',
    clienteNombre: 'María Lagos',
    estado: 'cancelado',
    montoTotal: 3000,
    items: [
      {
        ordenItemId: 'itm-7',
        productoNombre: 'Sándwich Ave Palta',
        cantidad: 1,
        precioUnitario: 3000,
      },
    ],
  },
  {
    ordenId: 'o-7',
    codigoOrden: 'CC-9807',
    cafeteriaId: 'c-1',
    cafeteriaNombre: 'Cafetería Central',
    clienteNombre: 'Javiera Rojas',
    estado: 'listo_para_retiro',
    montoTotal: 2400,
    items: [
      {
        ordenItemId: 'itm-8',
        productoNombre: 'Croissant Jamón y Queso',
        cantidad: 1,
        precioUnitario: 2400,
      },
    ],
  },
];

function dataDe(tree: ReactTestRenderer): Orden[] {
  const lista = tree.root.findByType(FlatList);
  return lista.props.data as Orden[];
}

async function renderizarPedidos(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<PedidosEntrantesScreen />);
    // Permite que resuelvan las promesas del fetch inicial dentro del act.
    await Promise.resolve();
  });
  return tree;
}

describe('Pantalla de pedidos del cajero', () => {
  beforeEach(() => {
    mockGetAccessToken.mockReset();
    mockFetchPedidos.mockReset();
    mockMarcarListo.mockReset();
    (useOrdenEstado as unknown as jest.Mock).mockReturnValue(null);
  });

  it('carga las órdenes con el token real y muestra la cola de activos por defecto', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    expect(mockGetAccessToken).toHaveBeenCalled();
    expect(mockFetchPedidos).toHaveBeenCalledWith('token-real');
    // Por defecto el listado es "Activos" (pagado + listo_para_retiro): el
    // pedido entregado queda fuera de la cola.
    expect(dataDe(tree)).toEqual([ordenesMock[0]]);

    const chipTodos = tree.root.findByProps({ testID: 'cajero-filtro-todos' });
    await act(async () => {
      chipTodos.props.onPress();
    });
    expect(dataDe(tree)).toEqual(ordenesMock);

    act(() => tree.unmount());
  }, 20000);

  it('muestra un mensaje claro ante 503 y no inventa pedidos', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockRejectedValue(new ApiError('Servicio no disponible', 503));

    const tree = await renderizarPedidos();

    const banner = tree.root.findByProps({ testID: 'cajero-error' });
    expect(textoDe(banner)).toContain('no está disponible en este momento');
    expect(dataDe(tree)).toEqual([]);
    expect(tree.root.findAllByProps({ testID: 'cajero-vacio' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('degrada con mensaje claro si la ruta de órdenes no existe (404)', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockRejectedValue(new ApiError('Not Found', 404));

    const tree = await renderizarPedidos();

    const banner = tree.root.findByProps({ testID: 'cajero-error' });
    expect(textoDe(banner)).toContain('aún no está disponible en el backend');
    expect(dataDe(tree)).toEqual([]);
    expect(tree.root.findAllByProps({ testID: 'cajero-vacio' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('reintenta la carga desde el banner de error', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockRejectedValueOnce(new ApiError('Servicio no disponible', 503));
    mockFetchPedidos.mockResolvedValueOnce(ordenesMock);

    const tree = await renderizarPedidos();
    expect(tree.root.findByProps({ testID: 'cajero-error' })).toBeTruthy();

    const reintentar = tree.root.findByProps({ testID: 'cajero-error-reintentar' });
    await act(async () => {
      reintentar.props.onPress();
      await Promise.resolve();
    });

    expect(mockFetchPedidos).toHaveBeenCalledTimes(2);
    expect(tree.root.findAllByProps({ testID: 'cajero-error' })).toHaveLength(0);
    expect(dataDe(tree)).toEqual([ordenesMock[0]]);

    act(() => tree.unmount());
  });

  it('muestra el estado vacío cuando no hay pedidos', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue([]);

    const tree = await renderizarPedidos();

    const vacio = tree.root.findByProps({ testID: 'cajero-vacio' });
    expect(textoDe(vacio)).toContain('No hay pedidos pendientes');

    act(() => tree.unmount());
  });

  it('no rompe sin token: delega el error normalizado a la API', async () => {
    mockGetAccessToken.mockReturnValue(null);
    mockFetchPedidos.mockRejectedValue(new ApiError('No autorizado', 401));

    const tree = await renderizarPedidos();

    expect(mockFetchPedidos).toHaveBeenCalledWith('');
    const banner = tree.root.findByProps({ testID: 'cajero-error' });
    expect(textoDe(banner)).toContain('Tu sesión expiró');

    act(() => tree.unmount());
  });

  it('filtra por estado usando valores del union EstadoOrden', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    const chipPagado = tree.root.findByProps({ testID: 'cajero-chip-🔵 Pagado (1)' });
    await act(async () => {
      chipPagado.props.onPress();
    });

    expect(dataDe(tree)).toEqual([ordenesMock[0]]);

    act(() => tree.unmount());
  }, 20000);

  it('filtra por búsqueda de folio o cliente', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    // El pedido o-2 está entregado, así que primero salimos de "Activos".
    const chipTodos = tree.root.findByProps({ testID: 'cajero-filtro-todos' });
    await act(async () => {
      chipTodos.props.onPress();
    });

    const buscador = tree.root.findByProps({ testID: 'cajero-buscador' });
    await act(async () => {
      buscador.props.onChangeText('CC-9802');
    });

    expect(dataDe(tree)).toEqual([ordenesMock[1]]);

    act(() => tree.unmount());
  }, 20000);

  it('filtra por las categorías básicas de activos y no retirados', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesFiltrosMock);

    const tree = await renderizarPedidos();

    // Cola por defecto: solo activos (pagado y listo_para_retiro).
    expect(dataDe(tree)).toEqual([ordenesFiltrosMock[0], ordenesFiltrosMock[6]]);

    const chipNoRetirados = tree.root.findByProps({ testID: 'cajero-filtro-no-retirados' });
    await act(async () => {
      chipNoRetirados.props.onPress();
    });
    expect(dataDe(tree)).toEqual([ordenesFiltrosMock[2], ordenesFiltrosMock[3]]);

    const chipActivos = tree.root.findByProps({ testID: 'cajero-filtro-activos' });
    await act(async () => {
      chipActivos.props.onPress();
    });
    expect(dataDe(tree)).toEqual([ordenesFiltrosMock[0], ordenesFiltrosMock[6]]);

    const chipTodos = tree.root.findByProps({ testID: 'cajero-filtro-todos' });
    await act(async () => {
      chipTodos.props.onPress();
    });
    expect(dataDe(tree)).toEqual(ordenesFiltrosMock);

    act(() => tree.unmount());
  }, 20000);

  it('limpia la búsqueda del listado con el botón ✕', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    const chipTodos = tree.root.findByProps({ testID: 'cajero-filtro-todos' });
    await act(async () => {
      chipTodos.props.onPress();
    });

    await act(async () => {
      tree.root.findByProps({ testID: 'cajero-buscador' }).props.onChangeText('ignacio');
    });
    expect(dataDe(tree)).toEqual([ordenesMock[0]]);

    await pulsarPorTexto(tree, '✕');

    expect(tree.root.findByProps({ testID: 'cajero-buscador' }).props.value).toBe('');
    expect(dataDe(tree)).toEqual(ordenesMock);

    act(() => tree.unmount());
  }, 20000);

  it('muestra mensaje específico cuando no hay pedidos activos', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue([ordenesMock[1]]);

    const tree = await renderizarPedidos();

    const vacio = tree.root.findByProps({ testID: 'cajero-vacio' });
    expect(textoDe(vacio)).toContain('No hay pedidos activos');

    act(() => tree.unmount());
  });

  it('marca un pedido pagado como listo y actualiza la tarjeta sin recargar', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);
    const lista = { ...ordenesMock[0], estado: 'listo_para_retiro' as const };
    mockMarcarListo.mockResolvedValue(lista);

    const tree = await renderizarPedidos();

    const botonesListo = (id: string) =>
      tree.root.findAll(
        (n) => n.props.testID === `Listo-para-retiro-${id}` && typeof n.type === 'string'
      );

    expect(botonesListo(ordenesMock[0].ordenId)).toHaveLength(1);
    expect(botonesListo(ordenesMock[1].ordenId)).toHaveLength(0);
    expect(
      tree.root.findByProps({ testID: 'Listo-para-retiro-o-1' }).props.accessibilityLabel
    ).toBe('Listo para retiro CC-9801');

    await act(async () => {
      tree.root.findByProps({ testID: 'Listo-para-retiro-o-1' }).props.onPress();
      await Promise.resolve();
    });

    expect(mockMarcarListo).toHaveBeenCalledWith('o-1', 'token-real');
    expect(textoDe(tree.root.findByProps({ testID: 'cajero-orden-o-1' }))).toContain(
      'Listo para Retiro'
    );
    expect(botonesListo('o-1')).toHaveLength(0);
    expect(tree.root.findByProps({ testID: 'cajero-ya-listo-o-1' })).toBeTruthy();

    act(() => tree.unmount());
  });

  it('muestra el error de /listo en la tarjeta y permite reintentar', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);
    mockMarcarListo.mockRejectedValueOnce(new ApiError('Conflicto', 409));

    const tree = await renderizarPedidos();

    await act(async () => {
      tree.root.findByProps({ testID: 'Listo-para-retiro-o-1' }).props.onPress();
      await Promise.resolve();
    });

    const error = tree.root.findByProps({ testID: 'cajero-listo-error-o-1' });
    expect(textoDe(error)).toContain('ya fue marcado como listo');

    mockMarcarListo.mockResolvedValueOnce({ ...ordenesMock[0], estado: 'listo_para_retiro' });
    await act(async () => {
      tree.root.findByProps({ testID: 'Listo-para-retiro-o-1' }).props.onPress();
      await Promise.resolve();
    });

    expect(mockMarcarListo).toHaveBeenCalledTimes(2);
    expect(tree.root.findAllByProps({ testID: 'cajero-listo-error-o-1' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('no ofrece marcar listo una orden que ya está lista', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue([ordenesFiltrosMock[6]]);

    const tree = await renderizarPedidos();

    expect(tree.root.findByProps({ testID: 'cajero-ya-listo-o-7' })).toBeTruthy();
    expect(
      tree.root.findAll(
        (n) => n.props.testID === 'Listo-para-retiro-o-7' && typeof n.type === 'string'
      )
    ).toHaveLength(0);

    act(() => tree.unmount());
  });
});

describe('mensajeErrorPedidos', () => {
  it('traduce cada tipo de falla a un mensaje claro', () => {
    expect(mensajeErrorPedidos(new ApiError('', 0))).toContain('conectar');
    expect(mensajeErrorPedidos(new ApiError('', 401))).toContain('sesión expiró');
    expect(mensajeErrorPedidos(new ApiError('', 403))).toContain('permisos');
    expect(mensajeErrorPedidos(new ApiError('', 404))).toContain('aún no está disponible');
    expect(mensajeErrorPedidos(new ApiError('', 503))).toContain(
      'no está disponible en este momento'
    );
  });

  it('usa el detalle del backend para otros errores', () => {
    expect(mensajeErrorPedidos(new ApiError('Falla interna', 500))).toBe('Falla interna');
  });
});

describe('mensajeErrorMarcarListo', () => {
  it('explica cada fallo al marcar el retiro como listo', () => {
    expect(mensajeErrorMarcarListo(new ApiError('', 0))).toContain('conexión');
    expect(mensajeErrorMarcarListo(new ApiError('', 401))).toContain('sesión expiró');
    expect(mensajeErrorMarcarListo(new ApiError('', 403))).toContain('permisos');
    expect(mensajeErrorMarcarListo(new ApiError('', 404))).toContain('No encontramos');
    expect(
      mensajeErrorMarcarListo(
        new ApiError('', 409, { status: 409, code: 'ESTADO_INVALIDO' } as never)
      )
    ).toContain('ya no está pagado');
    expect(mensajeErrorMarcarListo(new ApiError('Falla interna', 500))).toBe('Falla interna');
  });
});

describe('Búsqueda manual por código de orden (INT4-10)', () => {
  beforeEach(() => {
    mockGetAccessToken.mockReset();
    mockFetchPedidos.mockReset();
    limpiarRouter();
    (useOrdenEstado as unknown as jest.Mock).mockReturnValue(null);
  });

  it('encuentra la orden por folio corto ignorando mayúsculas y espacios', () => {
    expect(buscarOrdenPorCodigo(ordenesMock, '  cc-9801 ')).toEqual({
      tipo: 'exito',
      orden: ordenesMock[0],
    });
  });

  it('encuentra la orden por su id', () => {
    expect(buscarOrdenPorCodigo(ordenesMock, 'O-1')).toEqual({
      tipo: 'exito',
      orden: ordenesMock[0],
    });
  });

  it('reporta cuando el folio no existe', () => {
    expect(buscarOrdenPorCodigo(ordenesMock, 'CC-9999')).toEqual({
      tipo: 'no_encontrada',
      codigo: 'CC-9999',
    });
  });

  it('rechaza órdenes ya entregadas y canceladas', () => {
    expect(buscarOrdenPorCodigo(ordenesMock, 'CC-9802')).toEqual({
      tipo: 'ya_entregada',
      codigo: 'CC-9802',
    });
    expect(buscarOrdenPorCodigo(ordenesFiltrosMock, 'CC-9806')).toEqual({
      tipo: 'cancelada',
      codigo: 'CC-9806',
    });
  });

  it('pide un folio cuando el campo está vacío', () => {
    expect(buscarOrdenPorCodigo(ordenesMock, '   ')).toEqual({ tipo: 'vacia' });
  });

  it('valida el folio y navega a la confirmación de entrega con pedido y estado', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    const input = tree.root.findByProps({ testID: 'cajero-folio-input' });
    await act(async () => {
      input.props.onChangeText('cc-9801');
    });
    const validar = tree.root.findByProps({ testID: 'cajero-folio-validar' });
    await act(async () => {
      validar.props.onPress();
    });

    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cajero)/confirmacion-entrega',
      params: { pedido: 'o-1', estado: 'pagado' },
    });

    act(() => tree.unmount());
  }, 20000);

  it('muestra el error del mockup cuando el folio no existe', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    const input = tree.root.findByProps({ testID: 'cajero-folio-input' });
    await act(async () => {
      input.props.onChangeText('CC-9999');
    });
    const validar = tree.root.findByProps({ testID: 'cajero-folio-validar' });
    await act(async () => {
      validar.props.onPress();
    });

    const errorBanner = tree.root.findByProps({ testID: 'cajero-folio-error' });
    expect(textoDe(errorBanner)).toContain(
      'No se encontró ninguna orden con el código/folio: CC-9999'
    );

    act(() => tree.unmount());
  }, 20000);

  it('pide el folio cuando el campo está vacío desde la pantalla', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    const validar = tree.root.findByProps({ testID: 'cajero-folio-validar' });
    await act(async () => {
      validar.props.onPress();
    });

    const errorBanner = tree.root.findByProps({ testID: 'cajero-folio-error' });
    expect(textoDe(errorBanner)).toContain('Ingresa el folio o el código de la orden.');

    act(() => tree.unmount());
  }, 20000);

  it('rechaza una orden cancelada desde la pantalla', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesFiltrosMock);

    const tree = await renderizarPedidos();

    const input = tree.root.findByProps({ testID: 'cajero-folio-input' });
    await act(async () => {
      input.props.onChangeText('CC-9806');
    });
    const validar = tree.root.findByProps({ testID: 'cajero-folio-validar' });
    await act(async () => {
      validar.props.onPress();
    });

    const errorBanner = tree.root.findByProps({ testID: 'cajero-folio-error' });
    expect(textoDe(errorBanner)).toContain('El pedido fue cancelado y no puede entregarse.');
    expect(routerMock.replace).not.toHaveBeenCalled();

    act(() => tree.unmount());
  }, 20000);

  it('limpia el error del folio al volver a escribir', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    const validar = tree.root.findByProps({ testID: 'cajero-folio-validar' });
    await act(async () => {
      validar.props.onPress();
    });
    expect(tree.root.findByProps({ testID: 'cajero-folio-error' })).toBeTruthy();

    const input = tree.root.findByProps({ testID: 'cajero-folio-input' });
    await act(async () => {
      input.props.onChangeText('CC-9');
    });

    expect(tree.root.findAllByProps({ testID: 'cajero-folio-error' })).toHaveLength(0);

    act(() => tree.unmount());
  }, 20000);

  it('rechaza una orden ya entregada desde la pantalla', async () => {
    mockGetAccessToken.mockReturnValue('token-real');
    mockFetchPedidos.mockResolvedValue(ordenesMock);

    const tree = await renderizarPedidos();

    const input = tree.root.findByProps({ testID: 'cajero-folio-input' });
    await act(async () => {
      input.props.onChangeText('CC-9802');
    });
    const validar = tree.root.findByProps({ testID: 'cajero-folio-validar' });
    await act(async () => {
      validar.props.onPress();
    });

    const errorBanner = tree.root.findByProps({ testID: 'cajero-folio-error' });
    expect(textoDe(errorBanner)).toContain('Esta orden ya fue entregada.');
    expect(routerMock.replace).not.toHaveBeenCalled();

    act(() => tree.unmount());
  }, 20000);
});
