// src/__tests__/resultado-pago.test.tsx
//
// INT4-128: resultado-pago NO decide con el parámetro `estado` que venía del
// viejo flujo de Mercado Pago. Al ganar foco consulta GET /v1/compras/{id} y
// navega con el pago real: aprobado → QR, pendiente → seguimiento, rechazado →
// carrito (que no se vació).
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';

import ResultadoPagoScreen from '../app/(cliente)/resultado-pago';
import { TITULO_ERROR_BACKEND } from '../components/ErrorBackend';
import { obtenerCompra } from '../services/compras';
import { ApiError } from '../services/httpClient';
import { consultarPago } from '../services/pagos';
import { desmontar, limpiarRouter, pulsar, routerMock, texto } from '../test-utils';
import type { Compra, EstadoPago, MotivoPago, Orden, Pago } from '../types/domain';

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

jest.mock('../services/compras', () => ({
  obtenerCompra: jest.fn(),
}));

// INT4-130: el estado se consulta en /pago antes que en la compra.
jest.mock('../services/pagos', () => ({
  consultarPago: jest.fn(),
}));

const mockVaciar = jest.fn();
jest.mock('../context/CarritoContext', () => ({
  useCarrito: () => ({ vaciar: mockVaciar }),
}));

const mockObtenerCompra = obtenerCompra as unknown as jest.Mock;
const mockConsultarPago = consultarPago as unknown as jest.Mock;
const mockUseFocusEffect = useFocusEffect as unknown as jest.Mock;
const mockUseLocalSearchParams = useLocalSearchParams as unknown as jest.Mock;

function orden(sobre: Partial<Orden> = {}): Orden {
  return {
    ordenId: 'orden-1',
    codigoOrden: 'ORD-1',
    cafeteriaId: 'caf-1',
    cafeteriaNombre: 'Cafetería Central',
    estado: 'pendiente_pago',
    montoTotal: 1800,
    items: [],
    ...sobre,
  };
}

function pagoMock(estado: EstadoPago): Pago {
  const motivo: MotivoPago =
    estado === 'aprobado'
      ? 'aprobacion_simulada'
      : estado === 'rechazado'
        ? 'rechazo_simulado'
        : 'escenario_pendiente';

  return {
    pagoId: 'pago-456',
    compraId: 'compra-123',
    estado,
    motivo,
    montoTotal: 1800,
    moneda: 'CLP',
    simulado: true,
    proveedor: 'simulado',
    creadoAt: '2026-01-01T00:00:00Z',
    actualizadoAt: '2026-01-01T00:00:00Z',
    version: 1,
  };
}

function compraConPago(estadoPago: EstadoPago, sobre: Partial<Compra> = {}): Compra {
  return {
    compraId: 'compra-123',
    montoTotal: 1800,
    estado: 'pendiente_pago',
    ordenes: [orden()],
    pago: pagoMock(estadoPago),
    ...sobre,
  };
}

// El mock de useFocusEffect no ejecuta callbacks automáticamente: se invoca
// manualmente el último para simular que la pantalla ganó foco.
async function renderizarResultado(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<ResultadoPagoScreen />);
  });

  const llamadas = mockUseFocusEffect.mock.calls;
  const callback = llamadas[llamadas.length - 1][0];
  await act(async () => {
    callback();
  });

  return tree;
}

beforeEach(() => {
  limpiarRouter();
  mockUseFocusEffect.mockReset();
  mockObtenerCompra.mockReset();
  mockConsultarPago.mockReset();
  mockVaciar.mockReset();
  // Por defecto no hay pago en /pago: cada test con estado lo fija.
  mockConsultarPago.mockRejectedValue(new ApiError('PAGO_NO_ENCONTRADO', 404));
  mockUseLocalSearchParams.mockReset();
  mockUseLocalSearchParams.mockReturnValue({
    compraId: 'compra-123',
    pagoId: 'pago-456',
  });
});

describe('pantalla resultado-pago (estado real de Order)', () => {
  it('con pago aprobado navega al seguimiento con el compraId', async () => {
    mockObtenerCompra.mockResolvedValue(compraConPago('aprobado'));
    mockConsultarPago.mockResolvedValue(pagoMock('aprobado'));

    const tree = await renderizarResultado();

    expect(mockConsultarPago).toHaveBeenCalledWith('compra-123');
    expect(mockObtenerCompra).toHaveBeenCalledWith('compra-123');
    expect(mockVaciar).toHaveBeenCalledTimes(1);
    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });
    // Ya no hay botón "Ver QR": la pantalla navega directo a seguimientos.

    await pulsar(tree, 'resultado-volver');
    expect(routerMock.back).toHaveBeenCalled();

    desmontar(tree);
  });

  it('con pago pendiente navega a la orden en vivo con compraId y ordenId', async () => {
    mockObtenerCompra.mockResolvedValue(compraConPago('pendiente'));
    mockConsultarPago.mockResolvedValue(pagoMock('pendiente'));

    const tree = await renderizarResultado();

    expect(mockVaciar).toHaveBeenCalledTimes(1);
    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });
    expect(texto(tree, 'resultado-ir-seguimiento')).toBe('Seguir mi pedido');

    desmontar(tree);
  });

  it('con pago en conciliación sigue la orden en vivo aunque la compra diga pagado', async () => {
    mockConsultarPago.mockResolvedValue(pagoMock('requiere_conciliacion'));
    mockObtenerCompra.mockResolvedValue(
      compraConPago('requiere_conciliacion', { estado: 'pagado' })
    );

    const tree = await renderizarResultado();

    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });
    expect(routerMock.replace).not.toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/(cliente)/qr-retiro' })
    );

    desmontar(tree);
  });

  it('con pago rechazado ofrece volver al carrito sin vaciarlo', async () => {
    mockObtenerCompra.mockResolvedValue(compraConPago('rechazado'));
    mockConsultarPago.mockResolvedValue(pagoMock('rechazado'));

    const tree = await renderizarResultado();

    expect(routerMock.replace).not.toHaveBeenCalled();
    expect(mockVaciar).not.toHaveBeenCalled();
    expect(texto(tree, 'resultado-titulo')).toBe('Pago rechazado');
    expect(texto(tree, 'resultado-compra')).toContain('compra-123');
    expect(texto(tree, 'resultado-pago')).toContain('pago-456');

    await pulsar(tree, 'resultado-ir-carrito');
    expect(routerMock.replace).toHaveBeenCalledWith('/carrito');

    desmontar(tree);
  });

  it('no confía en el parámetro estado del flujo histórico', async () => {
    mockObtenerCompra.mockResolvedValue(compraConPago('rechazado'));
    mockConsultarPago.mockResolvedValue(pagoMock('rechazado'));
    mockUseLocalSearchParams.mockReturnValue({
      estado: 'exitoso',
      compraId: 'compra-123',
      paymentId: 'pago-456',
    });

    const tree = await renderizarResultado();

    expect(texto(tree, 'resultado-titulo')).toBe('Pago rechazado');
    // Con pago rechazado no hay navegación automática; el botón "Volver al carrito"
    // sigue existiendo.
    expect(routerMock.replace).not.toHaveBeenCalled();

    desmontar(tree);
  });

  it('si falla la consulta muestra error con reintento y vuelve a consultar', async () => {
    mockObtenerCompra
      .mockRejectedValueOnce(new ApiError('Servicio no disponible', 503))
      .mockResolvedValueOnce(compraConPago('aprobado'));

    const tree = await renderizarResultado();

    expect(texto(tree, 'resultado-titulo')).toBe(TITULO_ERROR_BACKEND);
    expect(texto(tree, 'resultado-mensaje')).toContain('Servicio no disponible');
    expect(() => tree.root.findByProps({ testID: 'resultado-cargando' })).toThrow();

    await pulsar(tree, 'resultado-reintentar');

    expect(mockObtenerCompra).toHaveBeenCalledTimes(2);
    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });

    desmontar(tree);
  });

  it('sin compraId no consulta el backend y explica el problema', async () => {
    mockUseLocalSearchParams.mockReturnValue({ estado: 'exitoso' });

    const tree = await renderizarResultado();

    expect(mockConsultarPago).not.toHaveBeenCalled();
    expect(mockObtenerCompra).not.toHaveBeenCalled();
    expect(texto(tree, 'resultado-mensaje')).toContain('No hay una compra asociada');

    desmontar(tree);
  });

  it('INT4-130: el estado del endpoint /pago manda aunque la compra diga otra cosa', async () => {
    mockConsultarPago.mockResolvedValue(pagoMock('pendiente'));
    mockObtenerCompra.mockResolvedValue(compraConPago('aprobado'));

    const tree = await renderizarResultado();

    expect(mockConsultarPago).toHaveBeenCalledWith('compra-123');
    expect(mockConsultarPago.mock.invocationCallOrder[0]).toBeLessThan(
      mockObtenerCompra.mock.invocationCallOrder[0]
    );
    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });

    desmontar(tree);
  });

  it('INT4-131: pagoId y estado fabricados en params no confirman el pago', async () => {
    mockUseLocalSearchParams.mockReturnValue({
      estado: 'exitoso',
      pagoId: 'pago-fabricado',
      paymentId: 'pay-fabricado',
      compraId: 'compra-123',
    });
    mockConsultarPago.mockResolvedValue(pagoMock('rechazado'));
    mockObtenerCompra.mockResolvedValue(compraConPago('rechazado'));

    const tree = await renderizarResultado();

    expect(mockConsultarPago).toHaveBeenCalledWith('compra-123');
    expect(mockConsultarPago.mock.invocationCallOrder[0]).toBeLessThan(
      mockObtenerCompra.mock.invocationCallOrder[0]
    );
    expect(texto(tree, 'resultado-titulo')).toBe('Pago rechazado');
    expect(routerMock.replace).not.toHaveBeenCalled();
    expect(() => tree.root.findByProps({ testID: 'resultado-ir-qr' })).toThrow();

    desmontar(tree);
  });

  it('INT4-131/132: timeout en /pago con params exitosos no inventa una aprobación', async () => {
    mockUseLocalSearchParams.mockReturnValue({
      estado: 'exitoso',
      pagoId: 'pago-fabricado',
      compraId: 'compra-123',
    });
    mockConsultarPago.mockRejectedValue(new ApiError('Network Error', 0));
    mockObtenerCompra.mockResolvedValue(compraConPago('pendiente'));

    const tree = await renderizarResultado();

    expect(texto(tree, 'resultado-titulo')).toBe(TITULO_ERROR_BACKEND);
    expect(texto(tree, 'resultado-mensaje')).toContain('Network Error');
    expect(routerMock.replace).not.toHaveBeenCalled();
    expect(() => tree.root.findByProps({ testID: 'resultado-ir-qr' })).toThrow();
    expect(() => tree.root.findByProps({ testID: 'resultado-cargando' })).toThrow();

    await pulsar(tree, 'resultado-reintentar');
    expect(mockConsultarPago).toHaveBeenCalledTimes(2);

    desmontar(tree);
  });

  it('INT4-132: un 409 de /pago muestra el detail del problem+json y permite reintentar', async () => {
    mockConsultarPago
      .mockRejectedValueOnce(new ApiError('La compra ya tiene un pago en curso.', 409))
      .mockResolvedValueOnce(pagoMock('aprobado'));
    mockObtenerCompra.mockResolvedValue(compraConPago('aprobado'));

    const tree = await renderizarResultado();

    expect(texto(tree, 'resultado-titulo')).toBe(TITULO_ERROR_BACKEND);
    expect(texto(tree, 'resultado-mensaje')).toBe('La compra ya tiene un pago en curso.');
    expect(mockObtenerCompra).not.toHaveBeenCalled();

    await pulsar(tree, 'resultado-reintentar');

    expect(mockObtenerCompra).toHaveBeenCalledWith('compra-123');
    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });

    desmontar(tree);
  });
});

// INT4-129: además de la navegación automática al ganar foco, cada botón de
// salida debe llevar a una pantalla real con los parámetros que esa pantalla
// necesita. Así no queda un resultado que solo "mira" el destino sin poder
// llegar a él (ni un carrito vacío al que volver tras un rechazo).
describe('INT4-129: salidas de resultado-pago sin pantallas huérfanas', () => {
  it('aprobado: al ganar foco navega a seguimientos (no hay botón de QR)', async () => {
    mockConsultarPago.mockResolvedValue(pagoMock('aprobado'));
    mockObtenerCompra.mockResolvedValue(compraConPago('aprobado'));

    const tree = await renderizarResultado();

    // La pantalla navegó a seguimientos al ganar foco.
    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });

    desmontar(tree);
  });

  it('pendiente: el botón en vivo reenvía a seguimientos con el compraId', async () => {
    mockConsultarPago.mockResolvedValue(pagoMock('pendiente'));
    mockObtenerCompra.mockResolvedValue(compraConPago('pendiente'));

    const tree = await renderizarResultado();
    limpiarRouter();

    await pulsar(tree, 'resultado-ir-seguimiento');

    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cliente)/seguimientos',
      params: { compraId: 'compra-123', ordenId: 'orden-1' },
    });

    desmontar(tree);
  });

  it('rechazado: además del carrito, ofrece Mis compras y el catálogo', async () => {
    mockConsultarPago.mockResolvedValue(pagoMock('rechazado'));
    mockObtenerCompra.mockResolvedValue(compraConPago('rechazado'));

    const tree = await renderizarResultado();

    await pulsar(tree, 'resultado-ir-carrito');
    expect(routerMock.replace).toHaveBeenCalledWith('/carrito');

    limpiarRouter();
    await pulsar(tree, 'resultado-ir-compras');
    expect(routerMock.replace).toHaveBeenCalledWith('/mis-compras');

    limpiarRouter();
    await pulsar(tree, 'resultado-ir-catalogo');
    expect(routerMock.replace).toHaveBeenCalledWith('/');

    desmontar(tree);
  });
});
