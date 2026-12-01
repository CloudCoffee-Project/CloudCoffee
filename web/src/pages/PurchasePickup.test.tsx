// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { PurchaseDetailPage } from './PurchaseDetailPage';
import { ApiRequestError } from '../services/httpClient';
import { getPickupCode } from '../services/pickup';
import { connectPurchaseRealtimeStream, getPurchase, type Purchase } from '../services/purchases';

const auth = vi.hoisted(() => ({ userId: 'user-1' }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../config/env', () => ({ env: { apiBaseUrl: 'http://localhost:18080' } }));
vi.mock('../services/pickup', async original => ({ ...await original<typeof import('../services/pickup')>(), getPickupCode: vi.fn() }));
vi.mock('../services/purchases', async original => ({ ...await original<typeof import('../services/purchases')>(),
  getPurchase: vi.fn(), connectPurchaseRealtimeStream: vi.fn(() => () => {}) }));

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const limite = () => new Date(Date.now() + 3_600_000).toISOString();
/** Compra multi cafetería: Central lista para retirar, Norte todavía en preparación. */
const compra = (centralEstado = 'listo_para_retiro', version = 3): Purchase => ({
  compraId: 'compra-1', clienteId: 'user-1', estado: 'pagado', montoTotal: 3600, moneda: 'CLP', reservaExpiraAt: '',
  pago: { estado: 'aprobado' }, creadoAt: '2026-11-23T16:00:00Z', version, ordenes: [
    { ordenId: 'a', cafeteriaNombre: 'Central', codigoOrden: 'CC-1', estado: centralEstado, montoTotal: 1800, version, retiroHasta: limite() },
    { ordenId: 'b', cafeteriaNombre: 'Norte', codigoOrden: 'CC-2', estado: 'pagado', montoTotal: 1800, version: 2, retiroHasta: limite() },
  ] });

beforeEach(() => {
  vi.clearAllMocks(); auth.userId = 'user-1';
  vi.mocked(getPurchase).mockResolvedValue(compra());
  vi.mocked(getPickupCode).mockImplementation(async ordenId => ({ ordenId, codigo: TOKEN, expiraAt: limite() }));
});
afterEach(cleanup);

function vista() {
  return render(<MemoryRouter initialEntries={['/compras/compra-1']}><Routes>
    <Route path="/compras/:compraId" element={<PurchaseDetailPage />} /></Routes></MemoryRouter>);
}

it('navega por orden dentro de la compra y pide el QR solo de la orden lista', async () => {
  vista();
  expect(await screen.findByRole('img', { name: 'Código QR de retiro' })).toBeTruthy();
  expect(getPickupCode).toHaveBeenCalledWith('a', expect.any(AbortSignal));

  fireEvent.click(screen.getByRole('button', { name: /CC-2 · Norte/ }));
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
  expect(screen.getByText(/se está preparando/)).toBeTruthy();
  expect(vi.mocked(getPickupCode).mock.calls.map(call => call[0])).toEqual(['a']);
});

it('tras un evento o una reconexión relee la compra por HTTP y retira el QR entregado', async () => {
  vista();
  await screen.findByRole('img', { name: 'Código QR de retiro' });
  const opciones = vi.mocked(connectPurchaseRealtimeStream).mock.calls.at(-1)![0];

  vi.mocked(getPurchase).mockResolvedValue(compra('entregado', 4));
  await act(async () => { opciones.onEvent?.({} as never); });
  await waitFor(() => expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull());
  expect(screen.getByText(/Pedido entregado/)).toBeTruthy();

  // Una respuesta HTTP más antigua (reconexión) no vuelve a mostrar el QR.
  vi.mocked(getPurchase).mockResolvedValue(compra('listo_para_retiro', 3));
  await act(async () => { opciones.onReconnect?.(); });
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
});

it('al recargar la pantalla vuelve a consultar el código y no lo guarda', async () => {
  vista();
  await screen.findByRole('img', { name: 'Código QR de retiro' });
  cleanup();
  vista();
  await screen.findByRole('img', { name: 'Código QR de retiro' });
  expect(getPickupCode).toHaveBeenCalledTimes(2);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(TOKEN);
});

it('una compra ajena no muestra órdenes ni código', async () => {
  vi.mocked(getPurchase).mockRejectedValue(new ApiRequestError(404, 'No encontrada', 'No existe una compra accesible con ese identificador.'));
  vista();
  expect((await screen.findByRole('alert')).textContent).toMatch(/No existe una compra accesible/);
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
  expect(getPickupCode).not.toHaveBeenCalled();
});
