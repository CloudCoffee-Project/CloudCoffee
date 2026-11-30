// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { AuthProvider } from '../contexts/AuthContext';
import { ApiRequestError, request } from '../services/httpClient';
import type { UserRole } from '../utils/jwt';

vi.mock('../config/env', () => ({
  env: {
    appTitle: 'CloudCoffee Test',
    apiBaseUrl: 'http://localhost:18080',
  },
}));

vi.mock('../services/httpClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/httpClient')>()),
  request: vi.fn(),
  refreshSession: vi.fn().mockResolvedValue(null),
}));

class SilentWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = SilentWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send() {}
  close() {
    this.readyState = SilentWebSocket.CLOSED;
  }
}

const cafCentral = '44444444-4444-4444-8444-444444444444';
const validOpaqueToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';

function createJwt(payload: { sub?: string; role: UserRole; cafeteriaId?: string | null }): string {
  const header = btoa(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = btoa(
    JSON.stringify({
      sub: payload.sub ?? '22222222-2222-4222-8222-222222222222',
      role: payload.role,
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...(payload.cafeteriaId ? { cafeteriaId: payload.cafeteriaId } : {}),
    }),
  );
  return `${header}.${body}.signature`;
}

function buildValidatedOrder(codigoOrden = 'ORD-901') {
  return {
    orden: {
      ordenId: '99999999-9999-4999-8999-999999999901',
      compraId: '30000000-0000-4000-8000-000000000001',
      codigoOrden,
      cafeteriaId: cafCentral,
      cafeteriaNombre: 'Cafetería Central',
      estado: 'listo_para_retiro',
      montoTotal: 4500,
      moneda: 'CLP',
      items: [
        {
          ordenItemId: '60000000-0000-4000-8000-000000000001',
          ofertaId: 'of-1',
          productoId: 'prod-1',
          productoNombre: 'Latte Vainilla',
          cantidad: 2,
          precioUnitario: 2250,
          subtotal: 4500,
        },
      ],
      reservaExpiraAt: null,
      retiroHasta: '2026-11-30T20:00:00Z',
      entregadoAt: null,
      creadoAt: '2026-11-30T18:00:00Z',
      actualizadoAt: '2026-11-30T18:05:00Z',
      version: 2,
    },
    expiraAt: '2026-11-30T20:00:00Z',
  };
}

function renderApp(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('Leer QR o código manual desde el panel de cajero (INT2-91)', () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalBarcodeDetector = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
  const originalMediaDevices = navigator.mediaDevices;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal('WebSocket', SilentWebSocket);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    globalThis.WebSocket = originalWebSocket;
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = originalBarcodeDetector;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it('escanea QR por cámara, detiene el stream y valida contra servidor sin confirmar entrega', async () => {
    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }));

    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(fakeStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const detectMock = vi.fn().mockResolvedValue([
      { rawValue: `  ${validOpaqueToken}  ` },
      { rawValue: 'segundo-codigo-simultaneo' },
    ]);
    class FakeBarcodeDetector {
      static async getSupportedFormats() {
        return ['qr_code'];
      }
      detect = detectMock;
    }
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = FakeBarcodeDetector;

    let resolveCameraValidation!: (value: unknown) => void;
    const deferredCameraValidation = new Promise((resolve) => {
      resolveCameraValidation = resolve;
    });

    vi.mocked(request).mockImplementation((path: string) => {
      if (path === '/v1/orders/validar-retiro') {
        return deferredCameraValidation;
      }
      throw new Error(`Ruta inesperada: ${path}`);
    });

    renderApp('/cajero/validar-retiro');

    fireEvent.click(screen.getByRole('button', { name: 'Activar cámara QR' }));

    await waitFor(() => {
      expect(request).toHaveBeenCalledTimes(1);
    });
    expect(stopTrack).toHaveBeenCalled();
    // Mientras valida la lectura de cámara, el envío manual queda bloqueado
    expect(screen.getByRole('button', { name: 'Validando código…' }).hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
      target: { value: 'intento-manual-simultaneo' },
    });
    fireEvent.submit(screen.getByLabelText('Código de retiro (token opaco)').closest('form')!);
    expect(request).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCameraValidation(buildValidatedOrder('ORD-901'));
    });

    expect(await screen.findByText('Orden ORD-901')).toBeTruthy();
    expect(screen.getByText('Código válido')).toBeTruthy();
    expect(screen.getByText('Listo para retiro')).toBeTruthy();
    expect(screen.getByText(/Latte Vainilla/i)).toBeTruthy();
    expect(screen.getAllByText('$4.500').length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByText(/Solo validación de lectura: esta consulta no registra ni confirma la entrega/i),
    ).toBeTruthy();

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stopTrack).toHaveBeenCalled();

    const validationCalls = vi
      .mocked(request)
      .mock.calls.filter(([url]) => url === '/v1/orders/validar-retiro');
    expect(validationCalls).toHaveLength(1);
    expect(JSON.parse(String(validationCalls[0][1]?.body))).toEqual({ codigo: validOpaqueToken });

    // INT2-91 jamás debe llamar a /entregar ni /listo
    expect(
      vi
        .mocked(request)
        .mock.calls.some(([url]) => String(url).includes('/entregar') || String(url).includes('/listo')),
    ).toBe(false);
  });

  it('maneja permiso denegado, cámara no disponible y detector no soportado permitiendo ingreso manual', async () => {
    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }));

    class FakeBarcodeDetector {
      static async getSupportedFormats() {
        return ['qr_code'];
      }
      detect = vi.fn().mockResolvedValue([]);
    }
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = FakeBarcodeDetector;

    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }))
      .mockRejectedValueOnce(Object.assign(new Error('No device'), { name: 'NotFoundError' }));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    vi.mocked(request).mockResolvedValueOnce(buildValidatedOrder('ORD-MANUAL-1'));

    renderApp('/cajero/validar-retiro');

    // 1. Permiso denegado
    fireEvent.click(screen.getByRole('button', { name: 'Activar cámara QR' }));
    expect(await screen.findByText('Permiso de cámara denegado')).toBeTruthy();

    // 2. Reintentar cámara -> dispositivo no disponible
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar cámara' }));
    expect(await screen.findByText('Cámara no disponible')).toBeTruthy();

    // 3. Fallback manual sigue completamente funcional
    fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
      target: { value: validOpaqueToken },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    expect(await screen.findByText('Orden ORD-MANUAL-1')).toBeTruthy();

    // 4. Detector QR no soportado en el navegador
    cleanup();
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = undefined;
    renderApp('/cajero/validar-retiro');

    fireEvent.click(screen.getByRole('button', { name: 'Activar cámara QR' }));
    expect(await screen.findByText('Lector QR no compatible en este navegador')).toBeTruthy();
  });

  it('no confía en datos alterados dentro del QR y maneja código inválido, impago/no listo, vencido, usado y otra cafetería', async () => {
    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }));

    const forgedQrPayload = JSON.stringify({
      ordenId: 'fake-id',
      codigoOrden: 'ORD-FAKE',
      estado: 'listo_para_retiro',
      montoTotal: 1,
    });

    vi.mocked(request)
      .mockRejectedValueOnce(
        new ApiRequestError(
          400,
          'No se pudo completar el retiro',
          'El código de retiro no es válido para esta operación.',
          '/problems/qr-invalido',
          '/orders/validar-retiro',
          [],
          'QR_INVALIDO',
        ),
      )
      .mockRejectedValueOnce(
        new ApiRequestError(
          409,
          'No se pudo completar el retiro',
          'La operación requiere pago y stock confirmados y un estado compatible.',
          '/problems/estado-invalido',
          '/orders/validar-retiro',
          [],
          'ESTADO_INVALIDO',
        ),
      )
      .mockRejectedValueOnce(
        new ApiRequestError(
          409,
          'No se pudo completar el retiro',
          'El plazo de retiro terminó.',
          '/problems/qr-vencido',
          '/orders/validar-retiro',
          [],
          'QR_VENCIDO',
        ),
      )
      .mockRejectedValueOnce(
        new ApiRequestError(
          409,
          'No se pudo completar el retiro',
          'La orden ya fue entregada.',
          '/problems/qr-utilizado',
          '/orders/validar-retiro',
          [],
          'QR_UTILIZADO',
        ),
      )
      .mockRejectedValueOnce(
        new ApiRequestError(
          404,
          'No se pudo completar el retiro',
          'No existe una orden accesible con ese identificador.',
          '/problems/orden-no-encontrada',
          '/orders/validar-retiro',
          [],
          'ORDEN_NO_ENCONTRADA',
        ),
      );

    renderApp('/cajero/validar-retiro');

    const input = screen.getByLabelText('Código de retiro (token opaco)');
    const submitBtn = screen.getByRole('button', { name: 'Validar código' });

    // 1. QR con JSON forjado: nunca muestra ORD-FAKE como válido, delega al backend -> 400 QR_INVALIDO
    fireEvent.change(input, { target: { value: forgedQrPayload } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText('Código de retiro inválido')).toBeTruthy();
    expect(screen.queryByText(/ORD-FAKE/)).toBeNull();

    // 2. Impago / no listo -> 409 ESTADO_INVALIDO
    fireEvent.change(input, { target: { value: 'token-impago-1' } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText('Pedido impago o no listo para retiro')).toBeTruthy();

    // 3. Expirado -> 409 QR_VENCIDO
    fireEvent.change(input, { target: { value: 'token-vencido-1' } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText('Código de retiro vencido')).toBeTruthy();

    // 4. Reutilizado -> 409 QR_UTILIZADO
    fireEvent.change(input, { target: { value: 'token-usado-1' } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText('Código ya utilizado')).toBeTruthy();

    // 5. Otra cafetería -> 404 ORDEN_NO_ENCONTRADA
    fireEvent.change(input, { target: { value: 'token-otra-caf-1' } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText('Orden de otra cafetería o no disponible')).toBeTruthy();
  });

  it('evita envíos/lecturas simultáneas y permite recuperar ante fallo transitorio de red o 503', async () => {
    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }));

    let resolveFirstRequest!: (value: unknown) => void;
    const deferredFirst = new Promise((resolve) => {
      resolveFirstRequest = resolve;
    });

    vi.mocked(request)
      .mockReturnValueOnce(deferredFirst as Promise<unknown>)
      .mockRejectedValueOnce(
        new ApiRequestError(
          503,
          'Servicio no disponible',
          'Order service temporalmente no disponible.',
        ),
      )
      .mockResolvedValueOnce(buildValidatedOrder('ORD-RECUPERADA'));

    renderApp('/cajero/validar-retiro');

    const input = screen.getByLabelText('Código de retiro (token opaco)');
    fireEvent.change(input, { target: { value: validOpaqueToken } });

    // Doble disparo rápido mientras la primera petición sigue en vuelo
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    fireEvent.submit(input.closest('form')!);

    expect(screen.getByRole('button', { name: 'Validando código…' }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(request).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstRequest(buildValidatedOrder('ORD-INFLIGHT'));
    });
    expect(await screen.findByText('Orden ORD-INFLIGHT')).toBeTruthy();

    // Segundo envío falla con 503 -> limpia resultado previo y ofrece reintentar con el mismo código
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    expect(await screen.findByText('No se pudo validar con el servidor')).toBeTruthy();
    expect(screen.queryByText('Orden ORD-INFLIGHT')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar validación' }));
    expect(await screen.findByText('Orden ORD-RECUPERADA')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('oculta datos y bloquea controles si la asignación es revocada (403) y valida permisos e integración en /cajero', async () => {
    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }));

    vi.mocked(request).mockImplementation(async (path: string, init) => {
      if (path.startsWith('/v1/orders?')) {
        return {
          content: [],
          number: 0,
          size: 20,
          totalElements: 0,
          totalPages: 0,
          first: true,
          last: true,
          empty: true,
        };
      }
      if (path === '/v1/orders/validar-retiro' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        if (body.codigo === validOpaqueToken) {
          return buildValidatedOrder('ORD-EMBEDDED');
        }
        throw new ApiRequestError(
          403,
          'Asignación no autorizada',
          'Tu asignación fue revocada en Auth.',
          '/problems/asignacion-no-autorizada',
          '/orders/validar-retiro',
          [],
          'ASIGNACION_NO_AUTORIZADA',
        );
      }
      throw new Error(`Ruta inesperada: ${path}`);
    });

    // 1. Uso integrado dentro de /cajero
    renderApp('/cajero');
    expect(await screen.findByRole('link', { name: 'Validar QR / código' })).toBeTruthy();

    const input = screen.getByLabelText('Código de retiro (token opaco)');
    fireEvent.change(input, { target: { value: validOpaqueToken } });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    expect(await screen.findByText('Orden ORD-EMBEDDED')).toBeTruthy();

    // Revocación 403 oculta el resultado anterior y bloquea controles
    fireEvent.change(input, { target: { value: 'otro-token-tras-revocacion' } });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    expect(await screen.findByText('Acceso o asignación no autorizada')).toBeTruthy();
    expect(screen.queryByText('Orden ORD-EMBEDDED')).toBeNull();
    expect(screen.queryByLabelText('Código de retiro (token opaco)')).toBeNull();

    cleanup();
    localStorage.clear();
    vi.clearAllMocks();

    // 2. Protección de ruta /cajero/validar-retiro para roles no permitidos y sin sesión
    renderApp('/cajero/validar-retiro');
    expect(screen.getByRole('heading', { name: 'Iniciar Sesión' })).toBeTruthy();
    cleanup();

    for (const unauthorizedRole of ['CLIENTE', 'ADMIN_CAFETERIA', 'SUPER_ADMIN'] as const) {
      localStorage.setItem('accessToken', createJwt({ role: unauthorizedRole }));
      renderApp('/cajero/validar-retiro');
      expect(screen.getByRole('heading', { name: 'Acceso restringido' })).toBeTruthy();
      cleanup();
    }

    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: null }));
    renderApp('/cajero/validar-retiro');
    expect(screen.getByRole('heading', { name: 'Personal sin cafetería asignada' })).toBeTruthy();
    expect(request).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(request).not.toHaveBeenCalled();
    });
  });

  it('no dispara validación tardía si el cajero detiene la cámara antes de resolverse el frame', async () => {
    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }));

    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(fakeStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    let resolveFrame!: (barcodes: Array<{ rawValue: string }>) => void;
    const detectMock = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFrame = resolve;
        }),
    );

    class FakeBarcodeDetector {
      static async getSupportedFormats() {
        return ['qr_code'];
      }
      detect = detectMock;
    }
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = FakeBarcodeDetector;

    renderApp('/cajero/validar-retiro');

    fireEvent.click(screen.getByRole('button', { name: 'Activar cámara QR' }));

    await waitFor(() => {
      expect(detectMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Detener cámara' }));
    expect(stopTrack).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFrame([{ rawValue: validOpaqueToken }]);
    });

    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Activar cámara QR' })).toBeTruthy();
  });
});
