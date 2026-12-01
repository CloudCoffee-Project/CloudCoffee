// src/__tests__/cajero-escaner.test.tsx
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { Linking } from 'react-native';

import EscanerQRScreen, { procesarCodigo } from '../app/(cajero)/escaner';
import { fetchPedidosEntrantes } from '../services/ordenes';
import { getAccessToken } from '../services/httpClient';
import { serializarQrRetiro } from '../services/qrRetiro';
import { useFocusEffect, useIsFocused } from 'expo-router';
import { useCameraPermissions } from 'expo-camera';
import { limpiarRouter, routerMock, textoDe } from '../test-utils';
import type { Orden, QrRetiro } from '../types/domain';

jest.mock('../services/ordenes', () => ({
  fetchPedidosEntrantes: jest.fn(),
}));

jest.mock('../services/httpClient', () => {
  const actual = jest.requireActual('../services/httpClient');
  return { ...actual, getAccessToken: jest.fn() };
});

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

// expo-camera es un módulo nativo: en los tests se reemplaza por un View que
// expone onBarcodeScanned para simular un escaneo, y el permiso queda mockeado.
jest.mock('expo-camera', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    useCameraPermissions: jest.fn(),
    CameraView: (props: {
      testID?: string;
      onBarcodeScanned?: (resultado: { data: string }) => void;
      barcodeScannerSettings?: { barcodeTypes: string[] };
    }) =>
      React.createElement(View, {
        testID: props.testID ?? 'cajero-camara',
        onBarcodeScanned: props.onBarcodeScanned,
        barcodeScannerSettings: props.barcodeScannerSettings,
      }),
  };
});

const mockFetchPedidos = fetchPedidosEntrantes as unknown as jest.Mock;
const mockGetAccessToken = getAccessToken as unknown as jest.Mock;
const mockUseIsFocused = useIsFocused as unknown as jest.Mock;
const mockUseCameraPermissions = useCameraPermissions as unknown as jest.Mock;
const mockUseFocusEffect = useFocusEffect as unknown as jest.Mock;

const CODIGO_RETIRO = 'd'.repeat(43);
const payloadValido: QrRetiro = {
  pedido: 'o-1',
  estado: 'listo_para_retiro',
  codigo: CODIGO_RETIRO,
};
const contenidoValido = serializarQrRetiro(payloadValido);

const ordenEntregable: Orden = {
  ordenId: 'o-1',
  codigoOrden: 'CC-9801',
  cafeteriaId: 'c-1',
  cafeteriaNombre: 'Cafetería Central',
  clienteNombre: 'Ignacio Soto',
  estado: 'listo_para_retiro',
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
};

const ordenYaEntregada: Orden = {
  ...ordenEntregable,
  codigoOrden: 'CC-9802',
  estado: 'entregado',
};

async function renderizarEscaner(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<EscanerQRScreen />);
    // Permite que resuelvan las promesas del fetch inicial dentro del act.
    await Promise.resolve();
  });
  return tree;
}

async function escanear(tree: ReactTestRenderer, contenido: string): Promise<void> {
  const camara = tree.root.findByProps({ testID: 'cajero-camara' });
  await act(async () => {
    camara.props.onBarcodeScanned({ data: contenido });
  });
}

/**
 * `Pressable` de RN 0.86 es un memo: el testID puede quedar en un nodo sin
 * `onPress`. Se busca la instancia que sí es pulsable.
 */
async function pulsarBoton(tree: ReactTestRenderer, testID: string): Promise<void> {
  const nodo = tree.root
    .findAllByProps({ testID })
    .find((candidato) => typeof candidato.props.onPress === 'function');
  if (!nodo) {
    throw new Error(`El nodo con testID "${testID}" no tiene onPress`);
  }
  await act(async () => {
    await nodo.props.onPress();
  });
}

describe('procesarCodigo (validación del QR sin cámara)', () => {
  it('valida el payload de un QR de retiro', () => {
    const resultado = procesarCodigo(contenidoValido, []);

    expect(resultado.tipo).toBe('exito');
    if (resultado.tipo === 'exito') {
      expect(resultado.payload).toEqual(payloadValido);
      expect(resultado.orden).toBeUndefined();
    }
  });

  it('rechaza un QR de una orden ya entregada usar el estado del payload', () => {
    const resultado = procesarCodigo(
      serializarQrRetiro({ pedido: 'o-9', estado: 'entregado', codigo: CODIGO_RETIRO }),
      []
    );

    expect(resultado.tipo).toBe('error');
    if (resultado.tipo === 'error') {
      expect(resultado.mensaje).toContain('ya fue utilizado');
    }
  });

  it('rechaza el QR aunque el payload diga otro estado si la orden ya está entregada', () => {
    const resultado = procesarCodigo(contenidoValido, [ordenYaEntregada]);

    expect(resultado.tipo).toBe('error');
    if (resultado.tipo === 'error') {
      expect(resultado.mensaje).toContain('ya fue utilizado');
    }
  });

  it('rechaza un QR cancelado en el listado', () => {
    const resultado = procesarCodigo(contenidoValido, [
      { ...ordenEntregable, codigoOrden: 'CC-9803', estado: 'cancelado' },
    ]);

    expect(resultado.tipo).toBe('error');
    if (resultado.tipo === 'error') {
      expect(resultado.mensaje).toContain('cancelado');
    }
  });

  it('rechaza contenido que no es un QR de retiro válido', () => {
    const resultado = procesarCodigo('texto-plano', []);

    expect(resultado.tipo).toBe('error');
  });

  it('rechaza el QR legacy sin código del backend con degradación clara', () => {
    const resultado = procesarCodigo(
      serializarQrRetiro({ pedido: 'o-1', estado: 'listo_para_retiro' }),
      []
    );

    expect(resultado.tipo).toBe('error');
    if (resultado.tipo === 'error') {
      expect(resultado.mensaje).toContain('no trae el código de retiro');
      expect(resultado.mensaje).toContain('no se registró ninguna entrega');
    }
  });

  it('degrada el token opaco mientras no exista /validar-retiro', () => {
    const resultado = procesarCodigo(CODIGO_RETIRO, []);

    expect(resultado.tipo).toBe('error');
    if (resultado.tipo === 'error') {
      expect(resultado.mensaje).toContain('validar-retiro');
      expect(resultado.mensaje).toContain('No se puede identificar la orden');
    }
  });
});

describe('Pantalla de escaneo de QR (cajero)', () => {
  const requestPermission = jest.fn();

  beforeEach(() => {
    mockGetAccessToken.mockReset();
    mockFetchPedidos.mockReset();
    requestPermission.mockReset();
    limpiarRouter();
    mockUseIsFocused.mockReturnValue(true);
    mockUseCameraPermissions.mockReset();
    mockUseCameraPermissions.mockReturnValue([{ granted: true }, requestPermission]);
    mockUseFocusEffect.mockClear();
    mockFetchPedidos.mockResolvedValue([]);
  });

  it('muestra la cámara y escanea solo códigos QR', async () => {
    mockFetchPedidos.mockResolvedValue([ordenEntregable]);
    const tree = await renderizarEscaner();

    const camara = tree.root.findByProps({ testID: 'cajero-camara' });
    expect(camara).toBeTruthy();
    expect(camara.props.barcodeScannerSettings).toEqual({ barcodeTypes: ['qr'] });

    act(() => tree.unmount());
  });

  it('navega a la pantalla de confirmación de entrega tras un QR válido', async () => {
    mockFetchPedidos.mockResolvedValue([ordenEntregable]);
    mockGetAccessToken.mockReturnValue('token-real');

    const tree = await renderizarEscaner();
    await escanear(tree, contenidoValido);

    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/(cajero)/confirmacion-entrega',
      params: { pedido: 'o-1', estado: 'listo_para_retiro', codigo: CODIGO_RETIRO },
    });

    act(() => tree.unmount());
  });

  it('rechaza un QR ya utilizado y permite volver a escanear', async () => {
    mockFetchPedidos.mockResolvedValue([ordenYaEntregada]);
    const tree = await renderizarEscaner();

    await escanear(tree, contenidoValido);

    const error = tree.root.findByProps({ testID: 'cajero-escaner-error' });
    expect(textoDe(error)).toContain('ya fue utilizado');

    const reintentar = tree.root.findByProps({ testID: 'cajero-escaner-reintentar' });
    await act(async () => {
      reintentar.props.onPress();
    });
    tree.root.findByProps({ testID: 'cajero-camara' });

    act(() => tree.unmount());
  });

  it('pide el permiso de cámara cuando está denegado', async () => {
    mockUseCameraPermissions.mockReturnValue([
      { granted: false, canAskAgain: true },
      requestPermission,
    ]);
    const tree = await renderizarEscaner();

    tree.root.findByProps({ testID: 'cajero-escaner-permiso' });

    const pedir = tree.root.findByProps({ testID: 'cajero-escaner-pedir-permiso' });
    await act(async () => {
      pedir.props.onPress();
    });
    expect(requestPermission).toHaveBeenCalled();

    act(() => tree.unmount());
  });

  it('muestra la pantalla del permiso mientras expo-camera lo resuelve', async () => {
    mockUseCameraPermissions.mockReturnValue([null, requestPermission]);

    const tree = await renderizarEscaner();

    expect(tree.root.findByProps({ testID: 'cajero-escaner-cargando' })).toBeTruthy();
    expect(tree.root.findAllByProps({ testID: 'cajero-camara' })).toHaveLength(0);
    // No se ofrece pedir permiso ni abrir ajustes antes de saber el estado.
    expect(tree.root.findAllByProps({ testID: 'cajero-escaner-permiso' })).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('activa la cámara cuando el usuario concede el permiso', async () => {
    mockUseCameraPermissions.mockReturnValue([
      { granted: false, canAskAgain: true },
      requestPermission,
    ]);
    const tree = await renderizarEscaner();

    tree.root.findByProps({ testID: 'cajero-escaner-permiso' });

    // El sistema concede el permiso y expo-camera re-renderiza la pantalla.
    mockUseCameraPermissions.mockReturnValue([{ granted: true }, requestPermission]);
    await act(async () => {
      tree.update(<EscanerQRScreen />);
    });

    expect(tree.root.findByProps({ testID: 'cajero-camara' })).toBeTruthy();
    expect(tree.root.findAllByProps({ testID: 'cajero-escaner-permiso' })).toHaveLength(0);

    act(() => tree.unmount());
  }, 20000);

  it('ofrece abrir los ajustes del teléfono cuando el permiso no se puede volver a pedir', async () => {
    mockUseCameraPermissions.mockReturnValue([
      { granted: false, canAskAgain: false },
      requestPermission,
    ]);
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);

    const tree = await renderizarEscaner();

    expect(tree.root.findByProps({ testID: 'cajero-escaner-pedir-permiso' })).toBeTruthy();
    await pulsarBoton(tree, 'cajero-escaner-abrir-ajustes');

    expect(openSettings).toHaveBeenCalled();
    // La pantalla sigue mostrando la explicación mientras vuelve de ajustes.
    expect(tree.root.findByProps({ testID: 'cajero-escaner-permiso' })).toBeTruthy();

    openSettings.mockRestore();
    act(() => tree.unmount());
  }, 20000);

  it('permite volver desde la pantalla del permiso', async () => {
    mockUseCameraPermissions.mockReturnValue([
      { granted: false, canAskAgain: true },
      requestPermission,
    ]);
    const tree = await renderizarEscaner();

    await pulsarBoton(tree, 'cajero-escaner-volver');

    expect(routerMock.back).toHaveBeenCalled();

    act(() => tree.unmount());
  });

  it('enciende y apaga la linterna de la cámara', async () => {
    const tree = await renderizarEscaner();

    const linterna = tree.root.findByProps({ testID: 'cajero-escaner-linterna' });
    expect(tree.root.findByProps({ testID: 'cajero-camara' }).props.enableTorch).toBe(false);

    await act(async () => {
      linterna.props.onPress();
    });
    expect(tree.root.findByProps({ testID: 'cajero-camara' }).props.enableTorch).toBe(true);
    expect(textoDe(tree.root.findByProps({ testID: 'cajero-escaner-linterna' }))).toContain(
      'Apagar'
    );

    await act(async () => {
      tree.root.findByProps({ testID: 'cajero-escaner-linterna' }).props.onPress();
    });
    expect(tree.root.findByProps({ testID: 'cajero-camara' }).props.enableTorch).toBe(false);

    act(() => tree.unmount());
  });

  it('vuelve a la pantalla anterior desde la cámara', async () => {
    const tree = await renderizarEscaner();

    await pulsarBoton(tree, 'cajero-escaner-volver');

    expect(routerMock.back).toHaveBeenCalled();

    act(() => tree.unmount());
  });

  it('ignora un segundo escaneo mientras navega a la confirmación', async () => {
    mockFetchPedidos.mockResolvedValue([ordenEntregable]);
    const tree = await renderizarEscaner();

    await escanear(tree, contenidoValido);
    // La cámara sigue montada hasta que el Stack cambia de pantalla; el
    // segundo evento no debe disparar otra navegación.
    await escanear(tree, contenidoValido);

    expect(routerMock.replace).toHaveBeenCalledTimes(1);

    act(() => tree.unmount());
  }, 20000);

  it('vuelve a la cámara cuando la pantalla recupera el foco', async () => {
    mockFetchPedidos.mockResolvedValue([ordenYaEntregada]);
    const tree = await renderizarEscaner();
    await escanear(tree, contenidoValido);

    tree.root.findByProps({ testID: 'cajero-escaner-error' });

    // `useFocusEffect` se ejecuta al volver desde la confirmación o al cerrar
    // el banner de error; la pantalla debe quedar lista para escanear otra vez.
    const llamadas = mockUseFocusEffect.mock.calls;
    const alEnfocar = llamadas[llamadas.length - 1][0] as () => void;
    await act(async () => {
      alEnfocar();
    });

    expect(tree.root.findByProps({ testID: 'cajero-camara' })).toBeTruthy();
    expect(tree.root.findAllByProps({ testID: 'cajero-escaner-error' })).toHaveLength(0);

    act(() => tree.unmount());
  }, 20000);

  it('no mantiene la cámara activa cuando la pantalla pierde el foco', async () => {
    mockUseIsFocused.mockReturnValue(false);
    mockFetchPedidos.mockResolvedValue([ordenEntregable]);
    const tree = await renderizarEscaner();

    tree.root.findByProps({ testID: 'cajero-escaner-inactivo' });
    expect(tree.root.findAllByProps({ testID: 'cajero-camara' })).toHaveLength(0);

    act(() => tree.unmount());
  });
});
