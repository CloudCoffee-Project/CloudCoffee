// src/__tests__/cliente-orden-boleta.test.tsx
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import DetalleOrdenScreen from '../app/(cliente)/orden/[id]';
import { useLocalSearchParams } from 'expo-router';
import { descargarBoleta, guardarBoletaEnDispositivo } from '../services/boletas';
import { obtenerOrden } from '../services/ordenes';
import { ApiError } from '../services/httpClient';
import { routerMock, textoDe } from '../test-utils';

jest.mock('../services/boletas', () => ({
  descargarBoleta: jest.fn(),
  guardarBoletaEnDispositivo: jest.fn(),
}));

jest.mock('../services/ordenes', () => ({
  obtenerOrden: jest.fn(),
}));

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

const mockUseLocalSearchParams = useLocalSearchParams as unknown as jest.Mock;
const mockDescargarBoleta = descargarBoleta as unknown as jest.Mock;
const mockGuardarBoleta = guardarBoletaEnDispositivo as unknown as jest.Mock;
const mockObtenerOrden = obtenerOrden as unknown as jest.Mock;

const bytesDePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // "%PDF"

async function renderizarPantalla(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<DetalleOrdenScreen />);
  });
  await act(async () => {});
  return tree;
}

beforeEach(() => {
  mockUseLocalSearchParams.mockReturnValue({ id: 'orden-1', creadoAt: '2026-05-20T14:30:00.000Z' });
  mockDescargarBoleta.mockReset();
  mockGuardarBoleta.mockReset();
  mockObtenerOrden.mockReset();
  mockObtenerOrden.mockResolvedValue({ ordenId: 'orden-1', creadoAt: '2026-05-20T14:30:00.000Z' });
});

describe('pantalla de detalle de orden (boleta)', () => {
  it('muestra el número de pedido y la fecha de emisión recibida por params', async () => {
    const tree = await renderizarPantalla();

    expect(textoDe(tree.root)).toContain('#orden-1');
    expect(textoDe(tree.root)).toContain('Descargar Boleta (PDF)');
    expect(textoDe(tree.root.findByProps({ testID: 'boleta-fecha-emision' }))).toContain('2026');

    act(() => tree.unmount());
  });

  it('muestra el estado vacío si no llega el id de la orden', async () => {
    mockUseLocalSearchParams.mockReturnValue({});

    const tree = await renderizarPantalla();

    expect(textoDe(tree.root)).toContain('No hay una orden seleccionada');

    act(() => tree.unmount());
  });

  it('descarga y guarda el PDF directamente en el dispositivo', async () => {
    mockDescargarBoleta.mockResolvedValue(bytesDePdf);
    mockGuardarBoleta.mockResolvedValue({
      estado: 'guardada',
      uri: 'file:///descargas/boleta-orden-1.pdf',
    });

    const tree = await renderizarPantalla();

    const boton = tree.root.findByProps({ testID: 'descargar-boleta' });
    await act(async () => {
      boton.props.onPress();
    });
    await act(async () => {});

    expect(mockDescargarBoleta).toHaveBeenCalledWith('orden-1');
    expect(mockGuardarBoleta).toHaveBeenCalledWith('orden-1', bytesDePdf, 'orden-1');

    const exito = tree.root.findByProps({ testID: 'boleta-exito' });
    expect(textoDe(exito)).toContain('Boleta descargada en tu dispositivo');

    act(() => tree.unmount());
  });

  it('no muestra error si el usuario cancela la selección de carpeta', async () => {
    mockDescargarBoleta.mockResolvedValue(bytesDePdf);
    mockGuardarBoleta.mockResolvedValue({ estado: 'cancelada' });

    const tree = await renderizarPantalla();

    const boton = tree.root.findByProps({ testID: 'descargar-boleta' });
    await act(async () => {
      boton.props.onPress();
    });
    await act(async () => {});

    expect(tree.root.findAllByProps({ testID: 'boleta-exito' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'boleta-error' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('muestra el estado de descarga mientras resuelve la petición', async () => {
    let resolverDescarga!: (bytes: Uint8Array) => void;
    mockDescargarBoleta.mockImplementation(
      () => new Promise<Uint8Array>((resolve) => (resolverDescarga = resolve))
    );

    const tree = await renderizarPantalla();

    const boton = tree.root.findByProps({ testID: 'descargar-boleta' });
    await act(async () => {
      boton.props.onPress();
    });

    expect(textoDe(tree.root)).toContain('Descargando boleta…');

    await act(async () => {
      resolverDescarga(bytesDePdf);
    });
    await act(async () => {});

    act(() => tree.unmount());
  });

  it('muestra el error normalizado si el gateway responde con problem+json', async () => {
    mockDescargarBoleta.mockRejectedValue(new ApiError('La orden aún no está pagada', 409));

    const tree = await renderizarPantalla();

    const boton = tree.root.findByProps({ testID: 'descargar-boleta' });
    await act(async () => {
      boton.props.onPress();
    });
    await act(async () => {});

    const banner = tree.root.findByProps({ testID: 'boleta-error' });
    expect(textoDe(banner)).toContain('La orden aún no está pagada');

    act(() => tree.unmount());
  });

  it('vuelve a la pantalla anterior con el botón Volver', async () => {
    const tree = await renderizarPantalla();

    const volver = tree.root.findByProps({ testID: 'volver-boleta' });
    await act(async () => {
      volver.props.onPress();
    });

    expect(routerMock.back).toHaveBeenCalled();

    act(() => tree.unmount());
  });
});
