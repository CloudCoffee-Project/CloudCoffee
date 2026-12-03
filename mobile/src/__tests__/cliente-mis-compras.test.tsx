// src/__tests__/cliente-mis-compras.test.tsx
// Cubre el historial de compras (INT4-50): carga/vacío/error con reintento, el
// listado con N°, estado y montos, y el enlace a la boleta en PDF de las
// órdenes de una compra pagada (INT4-48).
//
// Y las acciones del cliente (INT4-37): confirmar o cancelar la compra
// completa o una orden puntual, solo en los estados que lo permiten; la
// cancelación pide confirmación en pantalla antes de llamar al backend; la
// acción en vuelo deshabilita los botones para no repetirse; y el resultado
// (éxito con recarga del historial, o error del backend) se muestra en pantalla.
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import MisComprasScreen from '../app/(cliente)/mis-compras';
import { listarCampus } from '../services/catalog';
import { cancelarCompra, confirmarCompra, listarCompras } from '../services/compras';
import { cancelarOrden, confirmarOrden } from '../services/ordenes';
import { useFocusEffect } from 'expo-router';
import { ApiError } from '../services/httpClient';
import { limpiarRouter, pulsar, routerMock, textoDe } from '../test-utils';
import type { Campus, Compra, Orden, Pago } from '../types/domain';

jest.mock('../services/catalog', () => ({
  listarCampus: jest.fn(),
}));

jest.mock('../services/compras', () => ({
  listarCompras: jest.fn(),
  confirmarCompra: jest.fn(),
  cancelarCompra: jest.fn(),
}));

jest.mock('../services/ordenes', () => ({
  confirmarOrden: jest.fn(),
  cancelarOrden: jest.fn(),
}));

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

const mockListar = listarCompras as unknown as jest.Mock;
const mockListarCampus = listarCampus as unknown as jest.Mock;
const mockConfirmarCompra = confirmarCompra as unknown as jest.Mock;
const mockCancelarCompra = cancelarCompra as unknown as jest.Mock;
const mockConfirmarOrden = confirmarOrden as unknown as jest.Mock;
const mockCancelarOrden = cancelarOrden as unknown as jest.Mock;
const mockUseFocusEffect = useFocusEffect as unknown as jest.Mock;

function orden(id: string, sobre: Partial<Orden> = {}): Orden {
  return {
    ordenId: `orden-${id}`,
    codigoOrden: `ORD-${id}`,
    cafeteriaId: 'caf-1',
    cafeteriaNombre: 'Cafetería Central',
    estado: 'entregado',
    montoTotal: 2300,
    items: [],
    ...sobre,
  };
}

function compra(id: string, sobre: Partial<Compra> = {}): Compra {
  return {
    compraId: `compra-${id}`,
    montoTotal: 4300,
    estado: 'pagado',
    ordenes: [orden(id)],
    ...sobre,
  };
}

function pagoDe(creadoAt = '2026-05-20T14:30:00.000Z'): Pago {
  return {
    pagoId: 'pago-1',
    compraId: 'compra-1',
    estado: 'aprobado',
    motivo: 'proveedor_confirmado',
    montoTotal: 4300,
    moneda: 'CLP',
    simulado: false,
    proveedor: 'mercadopago',
    creadoAt,
    actualizadoAt: creadoAt,
    version: 1,
  };
}

// Orden que mantiene la compra en curso (aún no terminó su ciclo de retiro).
function ordenVigente(id: string, sobre: Partial<Orden> = {}): Orden {
  return orden(id, { estado: 'listo_para_retiro', ...sobre });
}

// Renderiza la pantalla y ejecuta el callback que el mock de useFocusEffect
// capturó (equivale a que la pantalla gane foco y cargue el historial).
async function renderizarMisCompras(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<MisComprasScreen />);
  });

  const llamadas = mockUseFocusEffect.mock.calls;
  const callback = llamadas[llamadas.length - 1][0];
  await act(async () => {
    callback();
  });

  return tree;
}

beforeEach(() => {
  mockListar.mockReset();
  mockListarCampus.mockReset();
  mockListarCampus.mockResolvedValue([]);
  mockConfirmarCompra.mockReset();
  mockCancelarCompra.mockReset();
  mockConfirmarOrden.mockReset();
  mockCancelarOrden.mockReset();
  mockUseFocusEffect.mockReset();
  limpiarRouter();
  mockConfirmarCompra.mockResolvedValue({});
  mockCancelarCompra.mockResolvedValue({});
  mockConfirmarOrden.mockResolvedValue({});
  mockCancelarOrden.mockResolvedValue({});
});

describe('pantalla de Mis Compras', () => {
  it('muestra el estado de carga mientras resuelve el historial', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<MisComprasScreen />);
    });

    expect(tree.root.findByProps({ testID: 'compras-cargando' })).toBeDefined();

    act(() => tree.unmount());
  });

  it('INT4-145: tiene un volver explícito', async () => {
    mockListar.mockResolvedValue([]);

    const tree = await renderizarMisCompras();
    await pulsar(tree, 'mis-compras-volver');

    expect(routerMock.back).toHaveBeenCalled();

    act(() => tree.unmount());
  });

  it('muestra el estado vacío cuando el cliente no tiene compras', async () => {
    mockListar.mockResolvedValue([]);

    const tree = await renderizarMisCompras();

    expect(tree.root.findByProps({ testID: 'compras-vacio' })).toBeDefined();
    expect(tree.root.findAllByProps({ testID: 'lista-compras' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('desde el estado vacío lleva al catálogo', async () => {
    mockListar.mockResolvedValue([]);

    const tree = await renderizarMisCompras();

    const boton = tree.root.findByProps({ testID: 'compras-vacio-accion' });
    expect(textoDe(boton)).toContain('Ir al catálogo');

    await act(async () => {
      boton.props.onPress();
    });

    expect(routerMock.push).toHaveBeenCalledWith('/(cliente)');

    act(() => tree.unmount());
  });

  it('lista una compra vigente con fecha, monto total y estado por subcompra', async () => {
    mockListar.mockResolvedValue([
      compra('c1', {
        estado: 'pagado',
        pago: pagoDe(),
        ordenes: [ordenVigente('a')],
      }),
    ]);

    const tree = await renderizarMisCompras();

    const item1 = tree.root.findByProps({ testID: 'compra-item-compra-c1' });
    // La cabecera muestra el n° de pedido (chico) y la fecha de compra.
    expect(textoDe(item1)).toContain('Pedido #compra-c1');
    expect(textoDe(item1)).toContain('2026');
    expect(textoDe(item1)).toContain('$4.300');
    expect(textoDe(item1)).toContain('Cafetería Central');
    // El estado de la compra no se repite en la cabecera: el dato real de
    // retiro vive en cada subcompra.
    expect(tree.root.findAllByProps({ testID: 'compra-estado-compra-c1' })).toHaveLength(0);
    expect(textoDe(item1)).toContain('🟢 Listo para Retiro');

    act(() => tree.unmount());
  });

  it('muestra «Campus · Cafetería» por cada orden, aunque la compra tenga sedes distintas', async () => {
    const campus: Campus[] = [
      {
        id: 'campus-1',
        nombre: 'Campus San Francisco',
        direccion: 'Manuel Montt 056, Temuco',
        cafeterias: [{ id: 'caf-1', nombre: 'Cafetería Central' }],
      },
      {
        id: 'campus-2',
        nombre: 'Campus San Juan Pablo II',
        direccion: 'Peligde, Temuco',
        cafeterias: [{ id: 'caf-2', nombre: 'Cafetería Norte' }],
      },
    ];
    mockListarCampus.mockResolvedValue(campus);
    mockListar.mockResolvedValue([
      compra('c1', {
        ordenes: [
          ordenVigente('a', { cafeteriaId: 'caf-1', cafeteriaNombre: 'Cafetería Central' }),
          ordenVigente('b', { cafeteriaId: 'caf-2', cafeteriaNombre: 'Cafetería Norte' }),
        ],
      }),
    ]);

    const tree = await renderizarMisCompras();

    const item = tree.root.findByProps({ testID: 'compra-item-compra-c1' });
    const texto = textoDe(item);
    // Cada orden resuelve su propia sede: nunca una etiqueta única de compra.
    expect(texto).toContain('Campus San Francisco · Cafetería Central');
    expect(texto).toContain('Campus San Juan Pablo II · Cafetería Norte');

    act(() => tree.unmount());
  });

  it('si el catálogo de campus falla, igual lista las compras con su cafetería', async () => {
    mockListarCampus.mockRejectedValue(new ApiError('Catálogo no disponible', 503));
    mockListar.mockResolvedValue([compra('c1', { ordenes: [ordenVigente('a')] })]);

    const tree = await renderizarMisCompras();

    const item = tree.root.findByProps({ testID: 'compra-item-compra-c1' });
    expect(textoDe(item)).toContain('Cafetería Central');
    expect(textoDe(item)).not.toContain('undefined');

    act(() => tree.unmount());
  });

  it('separa las compras en En curso, Retirados, No retirados y Canceladas', async () => {
    mockListar.mockResolvedValue([
      compra('v', { estado: 'pagado', ordenes: [ordenVigente('v')] }),
      compra('r', { estado: 'pagado', ordenes: [orden('r', { estado: 'entregado' })] }),
      compra('n', {
        estado: 'pagado',
        ordenes: [orden('n', { estado: 'no_retirado_final' })],
      }),
      compra('c', {
        estado: 'cancelado',
        ordenes: [orden('c', { estado: 'cancelado' })],
      }),
      // Mixta: una subcompra retirada y otra no retirada. Va a No retirados,
      // pero la tarjeta avisa que parte sí se retiró.
      compra('parcial', {
        estado: 'pagado',
        ordenes: [
          orden('p1', { estado: 'entregado' }),
          orden('p2', { estado: 'no_retirado_final' }),
        ],
      }),
      // Mixta: una subcompra retirada y otra cancelada. Va a Retirados, con
      // aviso de la parte cancelada.
      compra('mixta-cancelada', {
        estado: 'pagado',
        ordenes: [orden('mc1', { estado: 'entregado' }), orden('mc2', { estado: 'cancelado' })],
      }),
      // Todas las subcompras canceladas sin que la compra esté cancelada.
      compra('todas-canceladas', {
        estado: 'pagado',
        ordenes: [orden('tc', { estado: 'cancelado' })],
      }),
    ]);

    const tree = await renderizarMisCompras();

    // En curso es la sección inicial.
    expect(tree.root.findByProps({ testID: 'compra-item-compra-v' })).toBeDefined();
    expect(tree.root.findAllByProps({ testID: 'compra-item-compra-r' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'compra-item-compra-n' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'compra-item-compra-c' })).toHaveLength(0);

    await act(async () => {
      tree.root.findByProps({ testID: 'compras-tab-retirados' }).props.onPress();
    });
    expect(tree.root.findByProps({ testID: 'compra-item-compra-r' })).toBeDefined();
    expect(tree.root.findByProps({ testID: 'compra-item-compra-mixta-cancelada' })).toBeDefined();
    expect(
      textoDe(tree.root.findByProps({ testID: 'compra-mezcla-compra-mixta-cancelada' }))
    ).toContain('Parcialmente cancelada');
    expect(tree.root.findAllByProps({ testID: 'compra-item-compra-v' })).toHaveLength(0);

    await act(async () => {
      tree.root.findByProps({ testID: 'compras-tab-no_retirados' }).props.onPress();
    });
    expect(tree.root.findByProps({ testID: 'compra-item-compra-n' })).toBeDefined();
    expect(tree.root.findByProps({ testID: 'compra-item-compra-parcial' })).toBeDefined();
    expect(textoDe(tree.root.findByProps({ testID: 'compra-mezcla-compra-parcial' }))).toContain(
      'Parcialmente retirada'
    );
    expect(tree.root.findAllByProps({ testID: 'compra-item-compra-mixta-cancelada' })).toHaveLength(
      0
    );

    await act(async () => {
      tree.root.findByProps({ testID: 'compras-tab-canceladas' }).props.onPress();
    });
    expect(tree.root.findByProps({ testID: 'compra-item-compra-c' })).toBeDefined();
    expect(tree.root.findByProps({ testID: 'compra-item-compra-todas-canceladas' })).toBeDefined();
    expect(tree.root.findAllByProps({ testID: 'compra-item-compra-v' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('muestra el error del listado con botón de reintentar', async () => {
    mockListar
      .mockRejectedValueOnce(new ApiError('Servicio no disponible', 503))
      .mockResolvedValueOnce([compra('c1', { ordenes: [ordenVigente('a')] })]);

    const tree = await renderizarMisCompras();

    const error = tree.root.findByProps({ testID: 'compras-error' });
    expect(textoDe(error)).toContain('Servicio no disponible');

    await act(async () => {
      tree.root.findByProps({ testID: 'reintentar-compras' }).props.onPress();
    });

    expect(tree.root.findByProps({ testID: 'compra-item-compra-c1' })).toBeDefined();

    act(() => tree.unmount());
  });

  it('navega a la boleta en PDF de una orden de una compra pagada', async () => {
    mockListar.mockResolvedValue([compra('c1', { ordenes: [ordenVigente('c1')] })]);

    const tree = await renderizarMisCompras();

    const boton = tree.root.findByProps({ testID: 'boleta-orden-orden-c1' });
    await act(async () => {
      boton.props.onPress();
    });

    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/(cliente)/orden/[id]',
      params: { id: 'orden-c1', estado: 'listo_para_retiro', creadoAt: '' },
    });

    act(() => tree.unmount());
  });

  it('abre el seguimiento desde el historial con compraId y ordenId', async () => {
    mockListar.mockResolvedValue([compra('c1', { ordenes: [ordenVigente('c1')] })]);

    const tree = await renderizarMisCompras();

    const boton = tree.root.findByProps({ testID: 'seguir-orden-orden-c1' });
    expect(textoDe(boton)).toContain('Seguimiento');

    await act(async () => {
      boton.props.onPress();
    });

    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-c1', ordenId: 'orden-c1' },
    });

    act(() => tree.unmount());
  });

  it('no ofrece boleta para compras que aún no están pagadas', async () => {
    mockListar.mockResolvedValue([
      compra('c1', {
        estado: 'pendiente_pago',
        ordenes: [orden('a', { estado: 'pendiente_pago' })],
      }),
    ]);

    const tree = await renderizarMisCompras();

    expect(tree.root.findAllByProps({ testID: 'boleta-orden-orden-c1' })).toHaveLength(0);
    expect(routerMock.push).not.toHaveBeenCalled();

    act(() => tree.unmount());
  });
});

// INT4-37: confirmar o cancelar la compra completa o una orden puntual.
describe('confirmar y cancelar desde Mis Compras (INT4-37)', () => {
  it('confirma la compra completa y recarga el historial con el estado nuevo', async () => {
    mockListar
      .mockResolvedValueOnce([
        compra('c1', {
          estado: 'revision_requerida',
          ordenes: [orden('c1', { estado: 'revision_requerida' })],
        }),
      ])
      .mockResolvedValue([
        compra('c1', { estado: 'pagado', ordenes: [orden('c1', { estado: 'pagado' })] }),
      ]);

    const tree = await renderizarMisCompras();
    expect(textoDe(tree.root.findByProps({ testID: 'compra-item-compra-c1' }))).toContain(
      '🟡 Requiere revisión'
    );

    await act(async () => {
      tree.root.findByProps({ testID: 'compra-confirmar-compra-c1' }).props.onPress();
    });

    expect(mockConfirmarCompra).toHaveBeenCalledWith('compra-c1');
    // No es un POST de orden: confirmar la compra completa no toca pedidos sueltos.
    expect(mockConfirmarOrden).not.toHaveBeenCalled();
    expect(mockCancelarCompra).not.toHaveBeenCalled();
    // Tras la acción se recarga el historial y se muestra el estado que devolvió
    // el backend (aquí, ya pagada: sin acciones disponibles).
    expect(mockListar).toHaveBeenCalledTimes(2);
    expect(textoDe(tree.root.findByProps({ testID: 'compras-accion-mensaje' }))).toContain(
      'Confirmaste la compra'
    );
    const tarjeta = tree.root.findByProps({ testID: 'compra-item-compra-c1' });
    // La subcompra pagada explica que falta confirmar el retiro.
    expect(textoDe(tarjeta)).toContain('🔵 Esperando confirmación de retiro');
    expect(tree.root.findAllByProps({ testID: 'compra-confirmar-compra-c1' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('cancelar la compra pide confirmación en pantalla y solo después llama al backend', async () => {
    mockListar.mockResolvedValue([
      compra('c1', {
        estado: 'revision_requerida',
        ordenes: [orden('a', { estado: 'revision_requerida' })],
      }),
    ]);

    const tree = await renderizarMisCompras();

    // El primer toque solo abre la confirmación: no se cancela nada todavía.
    await act(async () => {
      tree.root.findByProps({ testID: 'compra-cancelar-compra-c1' }).props.onPress();
    });
    expect(mockCancelarCompra).not.toHaveBeenCalled();
    const pregunta = tree.root.findByProps({ testID: 'compra-confirmar-cancelacion-compra-c1' });
    expect(textoDe(pregunta)).toContain('¿Cancelar la compra completa');

    // "No, mantener" cierra la pregunta sin cancelar.
    await act(async () => {
      tree.root.findByProps({ testID: 'compra-mantener-compra-c1' }).props.onPress();
    });
    expect(mockCancelarCompra).not.toHaveBeenCalled();
    expect(
      tree.root.findAllByProps({ testID: 'compra-confirmar-cancelacion-compra-c1' })
    ).toHaveLength(0);

    // Ahora sí: confirmar la cancelación llama al endpoint de la compra.
    await act(async () => {
      tree.root.findByProps({ testID: 'compra-cancelar-compra-c1' }).props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ testID: 'compra-cancelar-confirmado-compra-c1' }).props.onPress();
    });

    expect(mockCancelarCompra).toHaveBeenCalledWith('compra-c1');
    expect(mockConfirmarCompra).not.toHaveBeenCalled();
    expect(textoDe(tree.root.findByProps({ testID: 'compras-accion-mensaje' }))).toContain(
      'Cancelaste la compra'
    );

    act(() => tree.unmount());
  });

  it('solo ofrece las acciones que el estado permite', async () => {
    mockListar.mockResolvedValue([
      // Pagada: la cafetería ya la cobró, no hay nada que hacer.
      compra('pagada', { estado: 'pagado', ordenes: [orden('a', { estado: 'pagado' })] }),
      // Cancelada: es historial, no se vuelve a tocar.
      compra('cancelada', {
        estado: 'cancelado',
        ordenes: [orden('b', { estado: 'cancelado' })],
      }),
      // En revisión: se puede confirmar o cancelar.
      compra('revision', {
        estado: 'revision_requerida',
        ordenes: [orden('c', { estado: 'revision_requerida' })],
      }),
      // Pendiente de pago (confirmando pago): sin acciones de cliente.
      compra('pendiente', {
        estado: 'pendiente_pago',
        ordenes: [orden('d', { estado: 'pendiente_pago' })],
      }),
    ]);

    const tree = await renderizarMisCompras();

    expect(tree.root.findAllByProps({ testID: 'compra-acciones-compra-pagada' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'compra-confirmar-compra-pagada' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'compra-cancelar-compra-cagada' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'compra-confirmar-compra-cancelada' })).toHaveLength(
      0
    );

    // En revisión se puede confirmar o cancelar; pendiente de pago no permite acciones.
    expect(tree.root.findByProps({ testID: 'compra-confirmar-compra-revision' })).toBeDefined();
    expect(tree.root.findByProps({ testID: 'compra-cancelar-compra-revision' })).toBeDefined();
    expect(tree.root.findAllByProps({ testID: 'compra-confirmar-compra-pendiente' })).toHaveLength(
      0
    );
    expect(tree.root.findAllByProps({ testID: 'compra-cancelar-compra-pendiente' })).toHaveLength(
      0
    );

    act(() => tree.unmount());
  });

  it('confirma una orden puntual sin tocar el resto de la compra', async () => {
    mockListar.mockResolvedValue([
      compra('c1', {
        estado: 'pendiente_pago',
        ordenes: [
          orden('a', { codigoOrden: 'ORD-A', estado: 'revision_requerida' }),
          orden('b', { codigoOrden: 'ORD-B', estado: 'pagado' }),
        ],
      }),
    ]);

    const tree = await renderizarMisCompras();

    // La orden en revisión sí se puede confirmar; la que ya está pagada no.
    await act(async () => {
      tree.root.findByProps({ testID: 'orden-confirmar-orden-a' }).props.onPress();
    });

    expect(mockConfirmarOrden).toHaveBeenCalledWith('orden-a');
    expect(mockCancelarOrden).not.toHaveBeenCalled();
    // La compra completa no se toca al actuar sobre un solo pedido.
    expect(mockConfirmarCompra).not.toHaveBeenCalled();
    expect(mockCancelarCompra).not.toHaveBeenCalled();

    act(() => tree.unmount());
  });

  it('cancela un pedido puntual con su propia confirmación', async () => {
    mockListar.mockResolvedValue([
      compra('c1', {
        estado: 'revision_requerida',
        ordenes: [orden('a', { codigoOrden: 'ORD-A', estado: 'revision_requerida' })],
      }),
    ]);

    const tree = await renderizarMisCompras();

    // La orden ya pagada de otra compra no tiene acciones (arriba lo cubre el
    // caso de la orden pagada); acá la de revisión sí.
    await act(async () => {
      tree.root.findByProps({ testID: 'orden-cancelar-orden-a' }).props.onPress();
    });
    expect(mockCancelarOrden).not.toHaveBeenCalled();
    expect(
      textoDe(tree.root.findByProps({ testID: 'orden-confirmacion-cancelar-orden-a' }))
    ).toContain('¿Cancelar el pedido #ORD-A');

    await act(async () => {
      tree.root.findByProps({ testID: 'orden-confirmar-cancelacion-orden-a' }).props.onPress();
    });

    expect(mockCancelarOrden).toHaveBeenCalledWith('orden-a');
    expect(mockCancelarCompra).not.toHaveBeenCalled();

    act(() => tree.unmount());
  });

  it('muestra el error del backend y no recarga si la acción falla', async () => {
    mockListar.mockResolvedValue([
      compra('c1', {
        estado: 'revision_requerida',
        ordenes: [orden('a', { estado: 'revision_requerida' })],
      }),
    ]);
    mockConfirmarCompra.mockRejectedValue(new ApiError('No se puede confirmar aún', 409));

    const tree = await renderizarMisCompras();

    await act(async () => {
      tree.root.findByProps({ testID: 'compra-confirmar-compra-c1' }).props.onPress();
    });

    const error = tree.root.findByProps({ testID: 'compras-accion-error' });
    expect(textoDe(error)).toContain('No pudimos completar la acción');
    expect(textoDe(error)).toContain('No se puede confirmar aún');
    // La lista sigue como estaba: no se recarga ni se pierde el historial.
    expect(mockListar).toHaveBeenCalledTimes(1);
    expect(tree.root.findByProps({ testID: 'compra-item-compra-c1' })).toBeDefined();
    // Y el botón vuelve a estar disponible para reintentar la acción.
    expect(tree.root.findByProps({ testID: 'compra-confirmar-compra-c1' }).props.disabled).toBe(
      false
    );

    act(() => tree.unmount());
  });

  it('con la acción en vuelo el botón se deshabilita y no se repite', async () => {
    mockListar.mockResolvedValue([
      compra('c1', {
        estado: 'revision_requerida',
        ordenes: [orden('a', { estado: 'revision_requerida' })],
      }),
    ]);
    // Promesa pendiente: el test controla cuándo termina la llamada.
    let terminar!: () => void;
    mockConfirmarCompra.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          terminar = resolve;
        })
    );

    const tree = await renderizarMisCompras();

    await act(async () => {
      tree.root.findByProps({ testID: 'compra-confirmar-compra-c1' }).props.onPress();
    });

    // Mientras viaja: spinner en el botón pulsado y deshabilitado.
    expect(tree.root.findByProps({ testID: 'compra-confirmar-cargando-compra-c1' })).toBeDefined();
    expect(tree.root.findByProps({ testID: 'compra-confirmar-compra-c1' }).props.disabled).toBe(
      true
    );

    // Un segundo toque no dispara una segunda llamada.
    await act(async () => {
      tree.root.findByProps({ testID: 'compra-confirmar-compra-c1' }).props.onPress();
    });
    expect(mockConfirmarCompra).toHaveBeenCalledTimes(1);

    await act(async () => {
      terminar();
    });

    // Al terminar se recarga y el botón queda habilitado otra vez.
    expect(mockListar).toHaveBeenCalledTimes(2);
    expect(tree.root.findByProps({ testID: 'compra-confirmar-compra-c1' }).props.disabled).toBe(
      false
    );

    act(() => tree.unmount());
  });
});
