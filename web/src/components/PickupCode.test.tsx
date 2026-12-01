// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PickupCode } from './PickupCode';
import { ApiRequestError } from '../services/httpClient';
import { getPickupCode } from '../services/pickup';
import type { PurchaseOrder } from '../services/purchases';

vi.mock('../config/env', () => ({ env: { apiBaseUrl: 'http://localhost:18080' } }));
vi.mock('../services/pickup', async original => ({ ...await original<typeof import('../services/pickup')>(), getPickupCode: vi.fn() }));

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const lista = (extra: Partial<PurchaseOrder> = {}): PurchaseOrder & { entregadoAt?: string | null } => ({
  ordenId: 'orden-1', cafeteriaNombre: 'Central', estado: 'listo_para_retiro', montoTotal: 1800, version: 3,
  retiroHasta: new Date(Date.now() + 3_600_000).toISOString(), ...extra });
const credencial = (expiraAt = new Date(Date.now() + 3_600_000).toISOString()) => ({ ordenId: 'orden-1', codigo: TOKEN, expiraAt });

beforeEach(() => { vi.clearAllMocks(); vi.useRealTimers(); localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);

it.each([
  ['pendiente_pago', /se confirme el pago/],
  ['revision_requerida', /se confirme el pago/],
  ['pagado', /se está preparando/],
  ['cancelado', /cancelada/],
  ['no_retirado_pendiente_revision', /plazo de retiro terminó/],
])('con la orden en %s no pide ni muestra el código', (estado, mensaje) => {
  render(<PickupCode order={lista({ estado })} onStale={vi.fn()} />);
  expect(getPickupCode).not.toHaveBeenCalled();
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
  expect(screen.getByText(mensaje)).toBeTruthy();
});

it('con la orden lista muestra el QR del token del servidor, la alternativa manual y la vigencia legible', async () => {
  const expira = new Date(Date.now() + 3_600_000).toISOString();
  vi.mocked(getPickupCode).mockResolvedValue(credencial(expira));
  render(<PickupCode order={lista()} onStale={vi.fn()} />);
  expect(await screen.findByRole('img', { name: 'Código QR de retiro' })).toBeTruthy();
  expect(getPickupCode).toHaveBeenCalledWith('orden-1', expect.any(AbortSignal));
  expect(screen.getByLabelText('Código para ingreso manual').textContent).toBe(TOKEN);
  expect(screen.getByText(/Válido hasta/).querySelector('time')?.getAttribute('dateTime')).toBe(expira);
  expect(screen.getByText(/Válido hasta/).textContent).not.toContain('T');
  // El código no se persiste en el navegador.
  expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(TOKEN);
});

it('retira la credencial cuando la orden pasa a entregada', async () => {
  vi.mocked(getPickupCode).mockResolvedValue(credencial());
  const vista = render(<PickupCode order={lista()} onStale={vi.fn()} />);
  await screen.findByRole('img', { name: 'Código QR de retiro' });
  vista.rerender(<PickupCode order={lista({ estado: 'entregado', version: 4, entregadoAt: '2026-11-23T16:30:00Z' } as Partial<PurchaseOrder>)} onStale={vi.fn()} />);
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
  expect(screen.queryByText(TOKEN)).toBeNull();
  expect(screen.getByText(/Pedido entregado/)).toBeTruthy();
  expect(getPickupCode).toHaveBeenCalledTimes(1);
});

it('al vencer el plazo retira el código y relee la compra', async () => {
  vi.useFakeTimers();
  const onStale = vi.fn();
  vi.mocked(getPickupCode).mockResolvedValue(credencial(new Date(Date.now() + 5_000).toISOString()));
  await act(async () => {
    render(<PickupCode order={lista()} onStale={onStale} />);
  });

  act(() => { vi.advanceTimersByTime(4_999); });
  expect(screen.getByRole('img', { name: 'Código QR de retiro' })).toBeTruthy();
  expect(onStale).not.toHaveBeenCalled();

  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/plazo de retiro terminó/);
  expect(onStale).toHaveBeenCalledTimes(1);
});

it('si Order ya no habilita el QR no lo muestra y actualiza la compra', async () => {
  const onStale = vi.fn();
  vi.mocked(getPickupCode).mockRejectedValue(new ApiRequestError(409, 'No se pudo completar el retiro',
    'La orden ya fue entregada.', null, null, [], 'QR_UTILIZADO'));
  render(<PickupCode order={lista()} onStale={onStale} />);
  expect((await screen.findByRole('alert')).textContent).toBe('La orden ya fue entregada.');
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
  expect(onStale).toHaveBeenCalledTimes(1);
});

it('una orden ajena o una sesión distinta no revela el código', async () => {
  vi.mocked(getPickupCode).mockRejectedValue(new ApiRequestError(404, 'No se pudo completar el retiro',
    'No existe una orden accesible con ese identificador.', null, null, [], 'ORDEN_NO_ENCONTRADA'));
  render(<PickupCode order={lista()} onStale={vi.fn()} />);
  expect((await screen.findByRole('alert')).textContent).toBe('No tienes acceso al código de esta orden.');
  expect(screen.queryByRole('img', { name: 'Código QR de retiro' })).toBeNull();
});

it('un error de red permite reintentar y una respuesta tardía no aparece tras desmontar', async () => {
  vi.mocked(getPickupCode).mockRejectedValueOnce(new Error('red')).mockResolvedValueOnce(credencial());
  render(<PickupCode order={lista()} onStale={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('img', { name: 'Código QR de retiro' })).toBeTruthy();
  cleanup();

  let resolver!: (valor: ReturnType<typeof credencial>) => void;
  vi.mocked(getPickupCode).mockImplementation((_id, signal) => new Promise((resolve, reject) => {
    resolver = resolve; signal?.addEventListener('abort', () => reject(new DOMException('abort', 'AbortError')));
  }));
  const vista = render(<PickupCode order={lista()} onStale={vi.fn()} />);
  await waitFor(() => expect(getPickupCode).toHaveBeenCalledTimes(3));
  const signal = vi.mocked(getPickupCode).mock.calls[2][1];
  vista.unmount();
  expect(signal?.aborted).toBe(true);
  resolver(credencial());
});
