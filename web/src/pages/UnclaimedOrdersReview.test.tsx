// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
const ordenVencidaId = '77777777-7777-4777-8777-777777777701';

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

function renderApp(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
}

function buildPendingOrderFixture(estado = 'no_retirado_pendiente_revision', version = 2) {
  return {
    ordenId: ordenVencidaId,
    compraId: '30000000-0000-4000-8000-000000000001',
    codigoOrden: 'ORD-701',
    cafeteriaId: cafCentral,
    cafeteriaNombre: 'Cafetería Central',
    estado,
    montoTotal: 8400,
    moneda: 'CLP',
    items: [
      {
        ordenItemId: '60000000-0000-4000-8000-000000000001',
        ofertaId: 'of-muffin',
        productoId: 'prod-muffin',
        productoNombre: 'Muffin Arándano',
        cantidad: 3,
        precioUnitario: 1800,
        subtotal: 5400,
      },
      {
        ordenItemId: '60000000-0000-4000-8000-000000000002',
        ofertaId: 'of-cafe',
        productoId: 'prod-cafe',
        productoNombre: 'Café Filtrado',
        cantidad: 2,
        precioUnitario: 1500,
        subtotal: 3000,
      },
    ],
    reservaExpiraAt: null,
    retiroHasta: '2026-11-30T16:00:00Z',
    entregadoAt: null,
    creadoAt: '2026-11-30T14:00:00Z',
    actualizadoAt: '2026-11-30T16:01:00Z',
    version,
  };
}

describe('Revisión de pedidos no retirados por ítem desde web (INT2-137)', () => {
  const originalWebSocket = globalThis.WebSocket;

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
  });

  it('navega desde /cajero, confirma una decisión mixta (reingreso + descarte) y refresca orden e inventario', async () => {
    localStorage.setItem(
      'accessToken',
      createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }),
    );

    let currentOrder = buildPendingOrderFixture('no_retirado_pendiente_revision', 2);
    let muffinStock = 7;
    const cafeStock = 8;

    vi.mocked(request).mockImplementation(async (path: string, init) => {
      if (path.startsWith('/v1/orders?')) {
        const query = new URLSearchParams(path.split('?')[1] ?? '');
        const estado = query.get('estado');
        const codigo = query.get('codigoOrden');
        const matchesEstado = !estado || currentOrder.estado === estado;
        const matchesCodigo = !codigo || currentOrder.codigoOrden === codigo;
        const content = matchesEstado && matchesCodigo ? [currentOrder] : [];
        return {
          content,
          number: 0,
          size: 20,
          totalElements: content.length,
          totalPages: content.length > 0 ? 1 : 0,
          first: true,
          last: true,
          empty: content.length === 0,
        };
      }

      if (path.startsWith(`/v1/catalog/cafeterias/${cafCentral}/ofertas`)) {
        return {
          content: [
            {
              id: 'of-muffin',
              productoNombre: 'Muffin Arándano',
              stock: muffinStock,
              reservadas: 0,
              activa: true,
              version: muffinStock === 7 ? 3 : 4,
            },
            {
              id: 'of-cafe',
              productoNombre: 'Café Filtrado',
              stock: cafeStock,
              reservadas: 0,
              activa: true,
              version: 2,
            },
          ],
          totalElements: 2,
          number: 0,
          totalPages: 1,
        };
      }

      if (path === `/v1/orders/${ordenVencidaId}/no-retirado/revisar` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        muffinStock += 2;
        currentOrder = buildPendingOrderFixture('no_retirado_final', 3);
        return new Response(
          JSON.stringify({
            orden: currentOrder,
            revisadoPor: '22222222-2222-4222-8222-222222222222',
            revisadoAt: '2026-11-30T16:15:00Z',
            items: body.items.map(
              (entry: { ordenItemId: string; ofertaId: string; decision: string; cantidad: number }) => ({
                ...entry,
                productoId: entry.ofertaId === 'of-muffin' ? 'prod-muffin' : 'prod-cafe',
                reingresado: entry.decision === 'REINGRESAR',
              }),
            ),
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      throw new Error(`Ruta inesperada en test: ${path}`);
    });

    renderApp('/cajero');

    // En el panel de cajero figura la acción directa para revisar el pedido vencido
    const reviewLink = await screen.findByRole('link', { name: 'Revisar ítems no retirados' });
    fireEvent.click(reviewLink);

    // Detalle abierto automáticamente con productos, cantidades e inventario actual
    expect(
      await screen.findByRole('heading', { name: 'Detalle de orden ORD-701' }),
    ).toBeTruthy();
    expect(screen.getByText('7 disponibles')).toBeTruthy();
    expect(screen.getByText('8 disponibles')).toBeTruthy();

    // Configurar decisión mixta en Muffin (2 reingresar + 1 descartar = 3) y descarte total en Café (0 + 2 = 2)
    fireEvent.change(screen.getByLabelText('Cantidad a reingresar de Muffin Arándano'), {
      target: { value: '2' },
    });
    fireEvent.change(screen.getByLabelText('Cantidad a descartar de Muffin Arándano'), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Todo a descarte en Café Filtrado' }));

    fireEvent.click(screen.getByRole('button', { name: 'Revisar resumen y confirmar' }));

    // Verificar resumen previo a enviar sin haber llamado aún al POST
    expect(
      await screen.findByRole('heading', { name: 'Resumen de confirmación antes de enviar' }),
    ).toBeTruthy();
    expect(screen.getByText('7 → 9 disponibles')).toBeTruthy();

    const postCallsBeforeConfirm = vi
      .mocked(request)
      .mock.calls.filter(([url]) => String(url).endsWith('/no-retirado/revisar'));
    expect(postCallsBeforeConfirm).toHaveLength(0);

    // Confirmar y enviar
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y enviar revisión' }));

    expect(
      await screen.findByText(/Revisión registrada para ORD-701/i),
    ).toBeTruthy();

    const postCalls = vi
      .mocked(request)
      .mock.calls.filter(([url]) => String(url).endsWith('/no-retirado/revisar'));
    expect(postCalls).toHaveLength(1);

    const [, postInit] = postCalls[0];
    const headers = postInit?.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toMatch(/^[\da-f-]{36}$/i);
    expect(JSON.parse(String(postInit?.body))).toEqual({
      items: [
        {
          ordenItemId: '60000000-0000-4000-8000-000000000001',
          ofertaId: 'of-muffin',
          decision: 'DESCARTAR',
          cantidad: 1,
        },
        {
          ordenItemId: '60000000-0000-4000-8000-000000000001',
          ofertaId: 'of-muffin',
          decision: 'REINGRESAR',
          cantidad: 2,
        },
        {
          ordenItemId: '60000000-0000-4000-8000-000000000002',
          ofertaId: 'of-cafe',
          decision: 'DESCARTAR',
          cantidad: 2,
        },
      ],
    });

    // Verificar refresco de inventario (Muffin 9 disponibles) y listado pendiente vacío
    const resultTable = screen.getByRole('table', {
      name: 'Resultado aplicado de revisión e inventario',
    });
    expect(within(resultTable).getAllByText('9 disponibles').length).toBeGreaterThanOrEqual(1);
    expect(
      await screen.findByText(/No hay pedidos no retirados pendientes de revisión/i),
    ).toBeTruthy();
  });

  it('valida cantidades incompletas, excesivas, negativas y no enteras antes de permitir confirmar', async () => {
    localStorage.setItem(
      'accessToken',
      createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }),
    );

    const pendingOrder = buildPendingOrderFixture();
    vi.mocked(request).mockImplementation(async (path: string) => {
      if (path.startsWith('/v1/orders?')) {
        return {
          content: [pendingOrder],
          number: 0,
          size: 20,
          totalElements: 1,
          totalPages: 1,
          first: true,
          last: true,
          empty: false,
        };
      }
      if (path.startsWith(`/v1/catalog/cafeterias/${cafCentral}/ofertas`)) {
        return { content: [], totalElements: 0, number: 0, totalPages: 0 };
      }
      throw new Error(`Ruta inesperada: ${path}`);
    });

    renderApp('/cajero/no-retirados');

    fireEvent.click(await screen.findByRole('button', { name: 'Revisar pedido ORD-701' }));
    const reingresarMuffin = await screen.findByLabelText(
      'Cantidad a reingresar de Muffin Arándano',
    );
    const descartarMuffin = screen.getByLabelText('Cantidad a descartar de Muffin Arándano');

    // 1. Suma incompleta (1 + 1 = 2 != 3)
    fireEvent.change(reingresarMuffin, { target: { value: '1' } });
    fireEvent.change(descartarMuffin, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar resumen y confirmar' }));
    expect(await screen.findByText(/es incompleta/i)).toBeTruthy();

    // 2. Suma superior a la original (2 + 2 = 4 > 3)
    fireEvent.change(reingresarMuffin, { target: { value: '2' } });
    fireEvent.change(descartarMuffin, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar resumen y confirmar' }));
    expect(await screen.findByText(/supera la cantidad original/i)).toBeTruthy();

    // 3. Cantidad negativa (-1)
    fireEvent.change(reingresarMuffin, { target: { value: '-1' } });
    fireEvent.change(descartarMuffin, { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar resumen y confirmar' }));
    expect(await screen.findByText(/no pueden ser negativas/i)).toBeTruthy();

    // 4. Cantidad decimal (1.5)
    fireEvent.change(reingresarMuffin, { target: { value: '1.5' } });
    fireEvent.change(descartarMuffin, { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar resumen y confirmar' }));
    expect(await screen.findByText(/cantidades enteras/i)).toBeTruthy();

    expect(
      screen.queryByRole('heading', { name: 'Resumen de confirmación antes de enviar' }),
    ).toBeNull();
    expect(
      vi.mocked(request).mock.calls.some(([url]) => String(url).includes('/no-retirado/revisar')),
    ).toBe(false);
  });

  it('reutiliza la misma Idempotency-Key ante fallo parcial recuperable (503 OPERACION_PENDIENTE) y ante fallo de refresco posterior', async () => {
    localStorage.setItem(
      'accessToken',
      createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }),
    );

    let currentOrder = buildPendingOrderFixture('no_retirado_pendiente_revision', 2);
    let postAttempt = 0;
    let failInventoryOnceAfterComplete = false;
    let muffinStock = 7;

    vi.mocked(request).mockImplementation(async (path: string, init) => {
      if (path.startsWith('/v1/orders?')) {
        const content =
          currentOrder.estado === 'no_retirado_pendiente_revision' ? [currentOrder] : [];
        return {
          content,
          number: 0,
          size: 20,
          totalElements: content.length,
          totalPages: content.length ? 1 : 0,
          first: true,
          last: true,
          empty: content.length === 0,
        };
      }

      if (path.startsWith(`/v1/catalog/cafeterias/${cafCentral}/ofertas`)) {
        if (failInventoryOnceAfterComplete) {
          failInventoryOnceAfterComplete = false;
          throw new ApiRequestError(
            503,
            'Catálogo ocupado',
            'Lectura de stock temporalmente no disponible.',
          );
        }
        return {
          content: [
            {
              id: 'of-muffin',
              productoNombre: 'Muffin Arándano',
              stock: muffinStock,
              reservadas: 0,
              activa: true,
              version: 4,
            },
          ],
          totalElements: 1,
          number: 0,
          totalPages: 1,
        };
      }

      if (path === `/v1/orders/${ordenVencidaId}/no-retirado/revisar` && init?.method === 'POST') {
        postAttempt += 1;
        if (postAttempt === 1) {
          throw new ApiRequestError(
            503,
            'No se pudo completar la revisión de no retirado',
            'No se pudo completar el reingreso en catálogo; reintenta con la misma clave.',
            '/problems/operacion-pendiente',
            `/orders/${ordenVencidaId}/no-retirado/revisar`,
            [],
            'OPERACION_PENDIENTE',
          );
        }

        muffinStock = 10;
        currentOrder = buildPendingOrderFixture('no_retirado_final', 3);
        failInventoryOnceAfterComplete = true;

        return new Response(
          JSON.stringify({
            orden: currentOrder,
            revisadoPor: '22222222-2222-4222-8222-222222222222',
            revisadoAt: '2026-11-30T16:20:00Z',
            items: [
              {
                ordenItemId: '60000000-0000-4000-8000-000000000001',
                ofertaId: 'of-muffin',
                productoId: 'prod-muffin',
                decision: 'REINGRESAR',
                cantidad: 3,
                reingresado: true,
              },
              {
                ordenItemId: '60000000-0000-4000-8000-000000000002',
                ofertaId: 'of-cafe',
                productoId: 'prod-cafe',
                decision: 'REINGRESAR',
                cantidad: 2,
                reingresado: true,
              },
            ],
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Idempotency-Replayed': 'true',
            },
          },
        );
      }

      throw new Error(`Ruta inesperada: ${path}`);
    });

    renderApp('/cajero/no-retirados');

    fireEvent.click(await screen.findByRole('button', { name: 'Revisar pedido ORD-701' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar resumen y confirmar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar y enviar revisión' }));

    // Primer intento recibe 503 OPERACION_PENDIENTE y muestra fallo parcial recuperable
    expect(
      await screen.findByText(/Fallo parcial o respuesta pendiente recuperable/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/reintenta con la misma clave/i),
    ).toBeTruthy();

    // Segundo intento reutiliza exactamente la misma Idempotency-Key
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar con la misma clave' }));

    expect(await screen.findByText(/Revisión registrada para ORD-701/i)).toBeTruthy();
    expect(
      screen.getByText(/Respuesta recuperada de una intención previa ya aplicada/i),
    ).toBeTruthy();

    // Además, el refresco de inventario falló una vez de forma recuperable sin reabrir ni reenviar el POST
    expect(
      await screen.findByText(/falló parcialmente la actualización del listado o del inventario/i),
    ).toBeTruthy();

    const postCalls = vi
      .mocked(request)
      .mock.calls.filter(([url]) => String(url).endsWith('/no-retirado/revisar'));
    expect(postCalls).toHaveLength(2);

    const key1 = (postCalls[0][1]?.headers as Record<string, string>)['Idempotency-Key'];
    const key2 = (postCalls[1][1]?.headers as Record<string, string>)['Idempotency-Key'];
    expect(key1).toMatch(/^[\da-f-]{36}$/i);
    expect(key2).toBe(key1);

    // Sincronizar manualmente recupera el stock actualizado (10 disponibles) sin enviar un 3er POST
    const syncButtons = screen.getAllByRole('button', { name: 'Sincronizar orden e inventario' });
    fireEvent.click(syncButtons[0]);

    await waitFor(() => {
      expect(screen.getByText('10 disponibles')).toBeTruthy();
    });
    expect(
      vi
        .mocked(request)
        .mock.calls.filter(([url]) => String(url).endsWith('/no-retirado/revisar')),
    ).toHaveLength(2);
  });

  it('provoca relectura de orden e inventario sin doble reingreso ante revisión concurrente/ya finalizada (409 ESTADO_INVALIDO)', async () => {
    localStorage.setItem(
      'accessToken',
      createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }),
    );

    let currentOrder = buildPendingOrderFixture('no_retirado_pendiente_revision', 2);
    let muffinStock = 7;

    vi.mocked(request).mockImplementation(async (path: string, init) => {
      if (path.startsWith('/v1/orders?')) {
        const query = new URLSearchParams(path.split('?')[1] ?? '');
        const estado = query.get('estado');
        const codigo = query.get('codigoOrden');
        const matchesEstado = !estado || currentOrder.estado === estado;
        const matchesCodigo = !codigo || currentOrder.codigoOrden === codigo;
        const content = matchesEstado && matchesCodigo ? [currentOrder] : [];
        return {
          content,
          number: 0,
          size: 20,
          totalElements: content.length,
          totalPages: content.length ? 1 : 0,
          first: true,
          last: true,
          empty: content.length === 0,
        };
      }

      if (path.startsWith(`/v1/catalog/cafeterias/${cafCentral}/ofertas`)) {
        return {
          content: [
            {
              id: 'of-muffin',
              productoNombre: 'Muffin Arándano',
              stock: muffinStock,
              reservadas: 0,
              activa: true,
              version: 5,
            },
          ],
          totalElements: 1,
          number: 0,
          totalPages: 1,
        };
      }

      if (path === `/v1/orders/${ordenVencidaId}/no-retirado/revisar` && init?.method === 'POST') {
        // Otro usuario acaba de cerrar la orden en paralelo (stock quedó en 9)
        currentOrder = buildPendingOrderFixture('no_retirado_final', 3);
        muffinStock = 9;
        throw new ApiRequestError(
          409,
          'No se pudo completar la revisión de no retirado',
          'Solo se pueden revisar órdenes en estado no_retirado_pendiente_revision.',
          '/problems/estado-invalido',
          `/orders/${ordenVencidaId}/no-retirado/revisar`,
          [],
          'ESTADO_INVALIDO',
        );
      }

      throw new Error(`Ruta inesperada: ${path}`);
    });

    renderApp('/cajero/no-retirados');

    fireEvent.click(await screen.findByRole('button', { name: 'Revisar pedido ORD-701' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar resumen y confirmar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar y enviar revisión' }));

    // Debe releer la orden (ahora en no_retirado_final) y el inventario (9 disponibles), bloqueando reenvío
    expect(await screen.findByText(/Orden ya revisada o cerrada:/i)).toBeTruthy();
    expect(screen.getByText('No retirado (final)')).toBeTruthy();
    expect(screen.getByText('9 disponibles')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirmar y enviar revisión' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar con la misma clave' })).toBeNull();

    // Solo hubo 1 POST y se releyó por código de orden
    expect(
      vi
        .mocked(request)
        .mock.calls.filter(([url]) => String(url).endsWith('/no-retirado/revisar')),
    ).toHaveLength(1);
    expect(
      vi
        .mocked(request)
        .mock.calls.some(([url]) => String(url).includes('codigoOrden=ORD-701')),
    ).toBe(true);
  });

  it('permite a ADMIN_CAFETERIA asignado revisar desde /admin/no-retirados y bloquea roles o cuentas sin permiso', async () => {
    localStorage.setItem(
      'accessToken',
      createJwt({ role: 'ADMIN_CAFETERIA', cafeteriaId: cafCentral }),
    );

    const pendingOrder = buildPendingOrderFixture();

    vi.mocked(request).mockImplementation(async (path: string, init) => {
      if (path === '/v1/auth/users/me') {
        return {
          id: '22222222-2222-4222-8222-222222222222',
          email: 'admin.central@cloudcoffee.cl',
          nombre: 'Admin',
          apellido: 'Central',
          telefono: null,
          rol: 'ADMIN_CAFETERIA',
        };
      }
      if (path.startsWith(`/v1/catalog/cafeterias/${cafCentral}/ofertas`)) {
        return {
          content: [
            {
              id: 'of-muffin',
              productoNombre: 'Muffin Arándano',
              stock: 5,
              reservadas: 0,
              activa: true,
              version: 1,
            },
          ],
          totalElements: 1,
          number: 0,
          totalPages: 1,
        };
      }
      if (path.startsWith('/v1/orders/ventas?')) {
        const query = new URLSearchParams(path.split('?')[1] ?? '');
        expect(query.get('estado')).toBe('no_retirado_pendiente_revision');
        return {
          content: [
            {
              ordenId: pendingOrder.ordenId,
              compraId: pendingOrder.compraId,
              codigoOrden: pendingOrder.codigoOrden,
              cafeteriaId: cafCentral,
              cafeteriaNombre: 'Cafetería Central',
              campusId: null,
              estado: 'no_retirado_pendiente_revision',
              montoTotal: pendingOrder.montoTotal,
              moneda: 'CLP',
              cantidadItems: 2,
              pagadoAt: '2026-11-30T14:00:00Z',
              entregadoAt: null,
            },
          ],
          number: 0,
          size: 20,
          totalElements: 1,
          totalPages: 1,
          first: true,
          last: true,
          empty: false,
        };
      }
      if (path === `/v1/orders/ventas/${ordenVencidaId}`) {
        return {
          venta: {
            ordenId: pendingOrder.ordenId,
            compraId: pendingOrder.compraId,
            codigoOrden: pendingOrder.codigoOrden,
            cafeteriaId: cafCentral,
            cafeteriaNombre: 'Cafetería Central',
            campusId: null,
            estado: 'no_retirado_pendiente_revision',
            montoTotal: pendingOrder.montoTotal,
            moneda: 'CLP',
            cantidadItems: 2,
            pagadoAt: '2026-11-30T14:00:00Z',
            entregadoAt: null,
          },
          items: pendingOrder.items,
        };
      }
      if (path === `/v1/orders/${ordenVencidaId}/no-retirado/revisar` && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            orden: buildPendingOrderFixture('no_retirado_final', 3),
            revisadoPor: '22222222-2222-4222-8222-222222222222',
            revisadoAt: '2026-11-30T16:30:00Z',
            items: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Ruta inesperada: ${path}`);
    });

    renderApp('/admin/no-retirados');

    fireEvent.click(await screen.findByRole('button', { name: 'Revisar pedido ORD-701' }));
    expect(await screen.findByText('Muffin Arándano')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Descartar todo el pedido' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revisar resumen y confirmar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar y enviar revisión' }));

    expect(await screen.findByText(/Revisión registrada para ORD-701/i)).toBeTruthy();

    cleanup();
    vi.clearAllMocks();

    // Roles no autorizados (CLIENTE y SUPER_ADMIN) no pueden entrar ni emitir consultas
    for (const unauthorizedRole of ['CLIENTE', 'SUPER_ADMIN'] as const) {
      localStorage.setItem('accessToken', createJwt({ role: unauthorizedRole }));
      renderApp('/cajero/no-retirados');
      expect(screen.getByRole('heading', { name: 'Acceso restringido' })).toBeTruthy();
      cleanup();

      renderApp('/admin/no-retirados');
      expect(screen.getByRole('heading', { name: 'Acceso restringido' })).toBeTruthy();
      cleanup();
    }
    expect(request).not.toHaveBeenCalled();

    // CAJERO sin cafetería asignada ve aviso y no emite llamadas HTTP
    localStorage.setItem('accessToken', createJwt({ role: 'CAJERO', cafeteriaId: null }));
    renderApp('/cajero/no-retirados');
    expect(
      screen.getByRole('heading', { name: 'Personal sin cafetería asignada' }),
    ).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it('muestra rechazo de catálogo (409) en confirmación y oculta datos ante revocación de asignación (403)', async () => {
    localStorage.setItem(
      'accessToken',
      createJwt({ role: 'CAJERO', cafeteriaId: cafCentral }),
    );

    const pendingOrder = buildPendingOrderFixture();
    let postCall = 0;

    vi.mocked(request).mockImplementation(async (path: string, init) => {
      if (path.startsWith('/v1/orders?')) {
        return {
          content: [pendingOrder],
          number: 0,
          size: 20,
          totalElements: 1,
          totalPages: 1,
          first: true,
          last: true,
          empty: false,
        };
      }
      if (path.startsWith(`/v1/catalog/cafeterias/${cafCentral}/ofertas`)) {
        return { content: [], totalElements: 0, number: 0, totalPages: 0 };
      }
      if (path === `/v1/orders/${ordenVencidaId}/no-retirado/revisar` && init?.method === 'POST') {
        postCall += 1;
        if (postCall === 1) {
          throw new ApiRequestError(
            409,
            'No se pudo completar la revisión de no retirado',
            'Catálogo rechazó el reingreso de stock.',
            '/problems/oferta-inactiva',
            `/orders/${ordenVencidaId}/no-retirado/revisar`,
            [],
            'OFERTA_INACTIVA',
          );
        }
        throw new ApiRequestError(
          403,
          'Asignación no autorizada',
          'Tu asignación a esta cafetería fue revocada.',
          '/problems/asignacion-no-autorizada',
          `/orders/${ordenVencidaId}/no-retirado/revisar`,
          [],
          'ASIGNACION_NO_AUTORIZADA',
        );
      }
      throw new Error(`Ruta inesperada: ${path}`);
    });

    renderApp('/cajero/no-retirados');

    fireEvent.click(await screen.findByRole('button', { name: 'Revisar pedido ORD-701' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar resumen y confirmar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar y enviar revisión' }));

    // 409 de catálogo se muestra visiblemente en la pantalla de confirmación
    expect(await screen.findByText('Catálogo rechazó el reingreso de stock.')).toBeTruthy();

    // Un segundo envío recibe 403 -> revoca acceso y oculta el detalle
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y enviar revisión' }));
    expect(
      await screen.findByRole('heading', { name: 'Asignación o permiso no autorizado' }),
    ).toBeTruthy();
    expect(screen.getByText('Tu asignación a esta cafetería fue revocada.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Detalle de orden ORD-701' })).toBeNull();
  });
});
