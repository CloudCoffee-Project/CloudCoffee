// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuth } from '../hooks/useAuth';
import {
  confirmOrderDelivery,
  markOrderReady,
} from '../services/cashierOperations';
import {
  type CashierOrder,
  type CashierOrderPage,
  type OrderRealtimeEvent,
  connectCashierOrdersStream,
  getCashierOrders,
} from '../services/cashierOrders';
import { ApiRequestError } from '../services/httpClient';
import {
  createQrBarcodeDetector,
  requestBackCameraStream,
  validatePickupCode,
} from '../services/pickupValidation';
import { CashierOrdersPage } from './CashierOrdersPage';
import { CashierPickupValidationPage } from './CashierPickupValidationPage';

vi.mock('../hooks/useAuth', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../services/cashierOrders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/cashierOrders')>();
  return {
    ...actual,
    getCashierOrders: vi.fn(),
    connectCashierOrdersStream: vi.fn(),
  };
});

vi.mock('../services/pickupValidation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/pickupValidation')>();
  return {
    ...actual,
    validatePickupCode: vi.fn(),
    createQrBarcodeDetector: vi.fn(),
    requestBackCameraStream: vi.fn(),
  };
});

vi.mock('../services/cashierOperations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/cashierOperations')>();
  return {
    ...actual,
    markOrderReady: vi.fn(),
    confirmOrderDelivery: vi.fn(),
  };
});

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function makeOrder(overrides: Partial<CashierOrder> = {}): CashierOrder {
  return {
    ordenId: 'ord-1',
    compraId: 'comp-1',
    codigoOrden: 'ORD-1001',
    cafeteriaId: 'caf-1',
    cafeteriaNombre: 'Cafetería Central',
    estado: 'pagado',
    montoTotal: 3200,
    moneda: 'CLP',
    items: [
      {
        ordenItemId: 'item-1',
        ofertaId: 'of-1',
        productoId: 'prod-1',
        productoNombre: 'Flat White',
        cantidad: 1,
        precioUnitario: 3200,
        subtotal: 3200,
      },
    ],
    reservaExpiraAt: null,
    retiroHasta: '2026-11-30T21:00:00Z',
    entregadoAt: null,
    creadoAt: '2026-11-30T18:00:00Z',
    actualizadoAt: '2026-11-30T18:05:00Z',
    version: 1,
    ...overrides,
  };
}

function makePage(content: CashierOrder[]): CashierOrderPage {
  return {
    content,
    number: 0,
    size: 20,
    totalElements: content.length,
    totalPages: 1,
    first: true,
    last: true,
    empty: content.length === 0,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderCashierPage() {
  return render(
    <MemoryRouter>
      <CashierOrdersPage />
    </MemoryRouter>,
  );
}

describe('CashierOperations flujo cajero web (INT2-92)', () => {
  let disconnectSpy: ReturnType<typeof vi.fn>;
  let capturedOnEvent: ((event: OrderRealtimeEvent) => void) | null;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    capturedOnEvent = null;
    disconnectSpy = vi.fn();

    vi.mocked(useAuth).mockReturnValue({
      isLoggedIn: true,
      isLoading: false,
      role: 'CAJERO',
      userId: 'cajero-1',
      cafeteriaId: 'caf-1',
      login: vi.fn(),
      logout: vi.fn(),
    });

    vi.mocked(connectCashierOrdersStream).mockImplementation(({ onEvent, onConnectionStateChange }) => {
      capturedOnEvent = onEvent;
      onConnectionStateChange?.('connected');
      return disconnectSpy as unknown as () => void;
    });

    vi.mocked(createQrBarcodeDetector).mockResolvedValue(null);
    vi.mocked(requestBackCameraStream).mockRejectedValue(new Error('Sin cámara en test'));
  });

  afterEach(() => {
    cleanup();
  });

  it('solo permite marcar listo pedidos pagados de la cafetería asignada y relee HTTP tras confirmar', async () => {
    const initialOrders = [
      makeOrder({ ordenId: 'ord-1', codigoOrden: 'ORD-1001', estado: 'pagado', cafeteriaId: 'caf-1' }),
      makeOrder({
        ordenId: 'ord-otra',
        codigoOrden: 'ORD-9999',
        estado: 'pagado',
        cafeteriaId: 'caf-otra',
        cafeteriaNombre: 'Cafetería Norte',
      }),
      makeOrder({
        ordenId: 'ord-unpaid',
        codigoOrden: 'ORD-1002',
        estado: 'pendiente_pago',
        cafeteriaId: 'caf-1',
      }),
      makeOrder({
        ordenId: 'ord-ready',
        codigoOrden: 'ORD-1003',
        estado: 'listo_para_retiro',
        cafeteriaId: 'caf-1',
      }),
    ];
    const readyOrder = makeOrder({
      ordenId: 'ord-1',
      codigoOrden: 'ORD-1001',
      estado: 'listo_para_retiro',
      cafeteriaId: 'caf-1',
      version: 2,
    });

    vi.mocked(getCashierOrders)
      .mockResolvedValueOnce(makePage(initialOrders))
      .mockResolvedValueOnce(makePage([readyOrder, ...initialOrders.slice(1)]));

    vi.mocked(markOrderReady).mockResolvedValueOnce({
      order: readyOrder,
      replayed: false,
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
    });

    renderCashierPage();

    const readyButtons = await screen.findAllByRole('button', { name: 'Marcar listo para retiro' });
    expect(readyButtons).toHaveLength(1);

    fireEvent.click(readyButtons[0]);

    await waitFor(() => {
      expect(markOrderReady).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(markOrderReady).mock.calls[0][0]).toBe('ord-1');
    expect(vi.mocked(markOrderReady).mock.calls[0][1]?.idempotencyKey).toMatch(UUID_REGEX);

    await waitFor(() => {
      expect(getCashierOrders).toHaveBeenCalledTimes(2);
    });

    expect(
      screen.getByText('Orden ORD-1001 marcada como lista para retiro.', { selector: 'div' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Marcar listo para retiro' })).toBeNull();
  });

  it('bloquea doble clic rápido al marcar pedido listo', async () => {
    const order = makeOrder({ ordenId: 'ord-1', codigoOrden: 'ORD-1001', estado: 'pagado' });
    const readyOrder = makeOrder({ ...order, estado: 'listo_para_retiro', version: 2 });
    const deferred = createDeferred<{ order: CashierOrder; replayed: boolean; idempotencyKey: string }>();

    vi.mocked(getCashierOrders)
      .mockResolvedValueOnce(makePage([order]))
      .mockResolvedValueOnce(makePage([readyOrder]));
    vi.mocked(markOrderReady).mockReturnValueOnce(deferred.promise);

    renderCashierPage();
    const button = await screen.findByRole('button', { name: 'Marcar listo para retiro' });

    fireEvent.click(button);
    fireEvent.click(button);

    expect(markOrderReady).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Marcando listo…' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    await act(async () => {
      deferred.resolve({
        order: readyOrder,
        replayed: false,
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
      });
    });

    await waitFor(() => {
      expect(getCashierOrders).toHaveBeenCalledTimes(2);
    });
  });

  it('reutiliza la misma Idempotency-Key al reintentar marcar listo tras error 503', async () => {
    const order = makeOrder({ ordenId: 'ord-1', codigoOrden: 'ORD-1001', estado: 'pagado' });
    const readyOrder = makeOrder({ ...order, estado: 'listo_para_retiro', version: 2 });

    vi.mocked(getCashierOrders)
      .mockResolvedValueOnce(makePage([order]))
      .mockResolvedValueOnce(makePage([readyOrder]));

    vi.mocked(markOrderReady)
      .mockRejectedValueOnce(new ApiRequestError(503, 'Servicio no disponible', 'Timeout temporal'))
      .mockResolvedValueOnce({
        order: readyOrder,
        replayed: false,
        idempotencyKey: 'reused',
      });

    renderCashierPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar listo para retiro' }));

    const retryButton = await screen.findByRole('button', { name: 'Reintentar marcar listo' });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(markOrderReady).toHaveBeenCalledTimes(2);
    });

    const firstKey = vi.mocked(markOrderReady).mock.calls[0][1]?.idempotencyKey;
    const secondKey = vi.mocked(markOrderReady).mock.calls[1][1]?.idempotencyKey;
    expect(firstKey).toMatch(UUID_REGEX);
    expect(secondKey).toBe(firstKey);
    await waitFor(() => {
      expect(getCashierOrders).toHaveBeenCalledTimes(2);
    });
  });

  it('ante 404 de otra cafetería al preparar muestra alerta segura y fuerza refresco HTTP sin reintentar con misma clave', async () => {
    const order = makeOrder({ ordenId: 'ord-1', codigoOrden: 'ORD-1001', estado: 'pagado' });

    vi.mocked(getCashierOrders)
      .mockResolvedValueOnce(makePage([order]))
      .mockResolvedValueOnce(makePage([]));
    vi.mocked(markOrderReady).mockRejectedValueOnce(
      new ApiRequestError(
        404,
        'No encontrada',
        'No existe una orden accesible con ese identificador.',
        null,
        null,
        [],
        'ORDEN_NO_ENCONTRADA',
      ),
    );

    renderCashierPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar listo para retiro' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('ORD-1001');
    expect(alert.textContent).toContain('cafetería asignada');
    expect(screen.queryByRole('button', { name: 'Reintentar marcar listo' })).toBeNull();
    await waitFor(() => {
      expect(getCashierOrders).toHaveBeenCalledTimes(2);
    });
  });

  it('confirma entrega tras validar código, evita doble clic, no persiste token y actualiza listado HTTP', async () => {
    const readyOrder = makeOrder({
      ordenId: 'ord-2',
      codigoOrden: 'ORD-2002',
      estado: 'listo_para_retiro',
      version: 2,
    });
    const deliveredOrder = makeOrder({
      ...readyOrder,
      estado: 'entregado',
      entregadoAt: '2026-11-30T19:30:00Z',
      version: 3,
    });
    const deferred = createDeferred<{ order: CashierOrder; replayed: boolean; idempotencyKey: string }>();

    vi.mocked(getCashierOrders)
      .mockResolvedValueOnce(makePage([readyOrder]))
      .mockResolvedValueOnce(makePage([deliveredOrder]));
    vi.mocked(validatePickupCode).mockResolvedValueOnce({
      orden: readyOrder,
      expiraAt: '2026-11-30T21:00:00Z',
    });
    vi.mocked(confirmOrderDelivery).mockReturnValueOnce(deferred.promise);

    renderCashierPage();
    await screen.findByText('ORD-2002');

    fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
      target: { value: `  ${TOKEN}  ` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));

    expect(
      await screen.findByText('Solo validación de lectura: esta consulta no registra ni confirma la entrega.'),
    ).toBeTruthy();

    const confirmBtn = screen.getByRole('button', { name: 'Confirmar entrega' });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);

    expect(confirmOrderDelivery).toHaveBeenCalledTimes(1);
    const [orderIdArg, codeArg, optsArg] = vi.mocked(confirmOrderDelivery).mock.calls[0];
    expect(orderIdArg).toBe('ord-2');
    expect(codeArg).toBe(TOKEN);
    expect(optsArg?.idempotencyKey).toMatch(UUID_REGEX);

    await act(async () => {
      deferred.resolve({
        order: deliveredOrder,
        replayed: false,
        idempotencyKey: optsArg?.idempotencyKey ?? 'uuid',
      });
    });

    expect(await screen.findByText('Entrega confirmada')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirmar entrega' })).toBeNull();
    await waitFor(() => {
      expect(getCashierOrders).toHaveBeenCalledTimes(2);
    });
    expect(screen.getAllByText('Entregado').length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(TOKEN);
  });

  it('reintenta confirmar entrega tras 503 con la misma Idempotency-Key y acepta replay idempotente', async () => {
    const readyOrder = makeOrder({
      ordenId: 'ord-2',
      codigoOrden: 'ORD-2002',
      estado: 'listo_para_retiro',
      version: 2,
    });
    const deliveredOrder = makeOrder({
      ...readyOrder,
      estado: 'entregado',
      entregadoAt: '2026-11-30T19:35:00Z',
      version: 3,
    });

    vi.mocked(getCashierOrders)
      .mockResolvedValueOnce(makePage([readyOrder]))
      .mockResolvedValueOnce(makePage([deliveredOrder]));
    vi.mocked(validatePickupCode).mockResolvedValueOnce({
      orden: readyOrder,
      expiraAt: '2026-11-30T21:00:00Z',
    });
    vi.mocked(confirmOrderDelivery)
      .mockRejectedValueOnce(new ApiRequestError(503, 'Error temporal', 'Red interrumpida'))
      .mockResolvedValueOnce({
        order: deliveredOrder,
        replayed: true,
        idempotencyKey: 'same',
      });

    renderCashierPage();
    await screen.findByText('ORD-2002');

    fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
      target: { value: TOKEN },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar entrega' }));

    const retryBtn = await screen.findByRole('button', { name: 'Reintentar confirmar entrega' });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(confirmOrderDelivery).toHaveBeenCalledTimes(2);
    });
    const firstKey = vi.mocked(confirmOrderDelivery).mock.calls[0][2]?.idempotencyKey;
    const secondKey = vi.mocked(confirmOrderDelivery).mock.calls[1][2]?.idempotencyKey;
    expect(firstKey).toMatch(UUID_REGEX);
    expect(secondKey).toBe(firstKey);

    expect(
      await screen.findByText('Confirmación idempotente recuperada del servidor sin duplicar la entrega.'),
    ).toBeTruthy();
    await waitFor(() => {
      expect(getCashierOrders).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ['QR_UTILIZADO', 409, 'Este código ya fue utilizado.'],
    ['QR_VENCIDO', 409, 'El código de retiro venció.'],
    ['ESTADO_INVALIDO', 409, 'La orden ya cambió de estado.'],
    ['IDEMPOTENCY_CONFLICT', 409, 'Conflicto de clave de idempotencia.'],
    ['ORDEN_NO_ENCONTRADA', 404, 'Orden de otra cafetería.'],
  ])(
    'ante %s (%i) invalida confirmación pendiente y fuerza refresco HTTP',
    async (code, status, detail) => {
      const readyOrder = makeOrder({
        ordenId: 'ord-2',
        codigoOrden: 'ORD-2002',
        estado: 'listo_para_retiro',
        version: 2,
      });

      vi.mocked(getCashierOrders)
        .mockResolvedValueOnce(makePage([readyOrder]))
        .mockResolvedValueOnce(makePage([{ ...readyOrder, estado: 'entregado', version: 3 }]));
      vi.mocked(validatePickupCode).mockResolvedValueOnce({
        orden: readyOrder,
        expiraAt: '2026-11-30T21:00:00Z',
      });
      vi.mocked(confirmOrderDelivery).mockRejectedValueOnce(
        new ApiRequestError(status, 'Error de estado', detail, null, null, [], code),
      );

      renderCashierPage();
      await screen.findByText('ORD-2002');

      fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
        target: { value: TOKEN },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Confirmar entrega' }));

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain('No se pudo confirmar la entrega');
      });
      expect(screen.queryByRole('button', { name: 'Confirmar entrega' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reintentar confirmar entrega' })).toBeNull();
      await waitFor(() => {
        expect(getCashierOrders).toHaveBeenCalledTimes(2);
      });
    },
  );

  it('evento WebSocket order.orden.entregada.v1 actualiza tarjeta e invalida confirmación pendiente concurrente', async () => {
    const readyOrder = makeOrder({
      ordenId: 'ord-2',
      codigoOrden: 'ORD-2002',
      estado: 'listo_para_retiro',
      version: 2,
    });
    const deliveredOrder = makeOrder({
      ...readyOrder,
      estado: 'entregado',
      entregadoAt: '2026-11-30T19:45:00Z',
      version: 3,
    });

    vi.mocked(getCashierOrders)
      .mockResolvedValueOnce(makePage([readyOrder]))
      .mockResolvedValueOnce(makePage([deliveredOrder]));
    vi.mocked(validatePickupCode).mockResolvedValueOnce({
      orden: readyOrder,
      expiraAt: '2026-11-30T21:00:00Z',
    });

    renderCashierPage();
    await screen.findByText('ORD-2002');

    fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
      target: { value: TOKEN },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    expect(await screen.findByRole('button', { name: 'Confirmar entrega' })).toBeTruthy();

    await act(async () => {
      capturedOnEvent?.({
        eventId: 'evt-1',
        eventType: 'order.orden.entregada.v1',
        occurredAt: '2026-11-30T19:45:00Z',
        timestamp: '2026-11-30T19:45:00Z',
        payload: {
          ordenId: 'ord-2',
          cafeteriaId: 'caf-1',
          estado: 'entregado',
          entregadoAt: '2026-11-30T19:45:00Z',
          version: 3,
        },
      });
    });

    expect(screen.queryByRole('button', { name: 'Confirmar entrega' })).toBeNull();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('confirmación pendiente fue invalidada');
    expect(screen.getByText(/^Entregado:/)).toBeTruthy();
    await waitFor(() => {
      expect(getCashierOrders).toHaveBeenCalledTimes(2);
    });
  });

  it('ante revocación 403 o sesión expirada 401 retira todas las acciones operativas y desconecta tiempo real', async () => {
    const paidOrder = makeOrder({ ordenId: 'ord-1', codigoOrden: 'ORD-1001', estado: 'pagado' });

    vi.mocked(getCashierOrders).mockResolvedValueOnce(makePage([paidOrder]));
    vi.mocked(markOrderReady).mockRejectedValueOnce(
      new ApiRequestError(
        403,
        'Prohibido',
        'Asignación de cajero revocada.',
        null,
        null,
        [],
        'ASIGNACION_NO_AUTORIZADA',
      ),
    );

    renderCashierPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar listo para retiro' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Acceso o asignación no autorizada');
    expect(alert.textContent).toContain('Asignación de cajero revocada.');
    expect(disconnectSpy).toHaveBeenCalled();

    expect(screen.queryByRole('button', { name: /Marcar listo/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirmar entrega/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Sincronizar ahora/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Filtrar/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Validar código/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Validar QR/i })).toBeNull();
  });

  it('retira acciones operativas inmediatamente si confirmar entrega responde 401', async () => {
    const readyOrder = makeOrder({
      ordenId: 'ord-2',
      codigoOrden: 'ORD-2002',
      estado: 'listo_para_retiro',
      version: 2,
    });

    vi.mocked(getCashierOrders).mockResolvedValueOnce(makePage([readyOrder]));
    vi.mocked(validatePickupCode).mockResolvedValueOnce({
      orden: readyOrder,
      expiraAt: '2026-11-30T21:00:00Z',
    });
    vi.mocked(confirmOrderDelivery).mockRejectedValueOnce(
      new ApiRequestError(401, 'No autorizado', 'Sesión expirada'),
    );

    renderCashierPage();
    await screen.findByText('ORD-2002');

    fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
      target: { value: TOKEN },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar entrega' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Acceso o asignación no autorizada');
    expect(disconnectSpy).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Confirmar entrega/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Validar código/i })).toBeNull();
  });

  it('cuando la sesión pierde cafeteriaId retira todas las acciones operativas sin mostrar Reintentar', async () => {
    const paidOrder = makeOrder({ ordenId: 'ord-1', codigoOrden: 'ORD-1001', estado: 'pagado' });
    vi.mocked(getCashierOrders).mockResolvedValueOnce(makePage([paidOrder]));

    const view = renderCashierPage();
    expect(await screen.findByRole('button', { name: 'Marcar listo para retiro' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sincronizar ahora' })).toBeTruthy();

    vi.mocked(useAuth).mockReturnValue({
      isLoggedIn: true,
      isLoading: false,
      role: 'CAJERO',
      userId: 'cajero-1',
      cafeteriaId: null,
      login: vi.fn(),
      logout: vi.fn(),
    });

    view.rerender(
      <MemoryRouter>
        <CashierOrdersPage />
      </MemoryRouter>,
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Acceso o asignación no autorizada');
    expect(disconnectSpy).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Marcar listo/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirmar entrega/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Sincronizar ahora/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Filtrar/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Validar código/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Reintentar/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Validar QR/i })).toBeNull();
  });

  it('en CashierPickupValidationPage ante 403 ASIGNACION_NO_AUTORIZADA al entregar retira enlaces y controles', async () => {
    const readyOrder = makeOrder({
      ordenId: 'ord-2',
      codigoOrden: 'ORD-2002',
      estado: 'listo_para_retiro',
      version: 2,
    });
    vi.mocked(validatePickupCode).mockResolvedValueOnce({
      orden: readyOrder,
      expiraAt: '2026-11-30T21:00:00Z',
    });
    vi.mocked(confirmOrderDelivery).mockRejectedValueOnce(
      new ApiRequestError(
        403,
        'Prohibido',
        'Sin asignación vigente en cafetería.',
        null,
        null,
        [],
        'ASIGNACION_NO_AUTORIZADA',
      ),
    );

    render(
      <MemoryRouter>
        <CashierPickupValidationPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Pedidos no retirados' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Código de retiro (token opaco)'), {
      target: { value: TOKEN },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validar código' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar entrega' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Acceso o asignación no autorizada');
    expect(screen.queryByRole('link', { name: 'Volver al panel de cajero' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Pedidos no retirados' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Inventario y stock' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirmar entrega/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Validar código/i })).toBeNull();
  });
});
