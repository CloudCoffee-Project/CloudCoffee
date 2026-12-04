// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { AuthProvider } from '../contexts/AuthContext';
import { connectCatalogStockStream, type CatalogStockStreamOptions } from '../services/catalog';
import { ApiRequestError, request } from '../services/httpClient';
import type { UserRole } from '../utils/jwt';

vi.mock('../config/env', () => ({ env: { appTitle: 'CloudCoffee', apiBaseUrl: 'http://localhost' } }));
vi.mock('../services/httpClient', async (load) => ({
  ...(await load<typeof import('../services/httpClient')>()), request: vi.fn(),
}));
vi.mock('../services/catalog', async (load) => ({
  ...(await load<typeof import('../services/catalog')>()), connectCatalogStockStream: vi.fn(),
}));

const cafeteria = 'central';
const path = `/v1/catalog/cafeterias/${cafeteria}/ofertas`;
const write = `${path}/cafe/ajustes-stock`;
const original = { id: 'cafe', productoNombre: 'Café', stock: 6, reservadas: 4, activa: true, version: 3 };
let offer: typeof original;
let stream: CatalogStockStreamOptions;
const unsubscribe = vi.fn();
const get = () => vi.mocked(request).mock.calls.filter(([url]) => url.startsWith(path + '?'));
const posts = () => vi.mocked(request).mock.calls.filter(([url]) => url === write);

function setup(role: UserRole, assignment: string | null = cafeteria, route?: string) {
  const token = btoa(JSON.stringify({
    sub: 'usuario', role, cafeteriaId: assignment, exp: Math.floor(Date.now() / 1000) + 3600,
  }));
  localStorage.setItem('accessToken', `e30.${token}.sig`);
  return render(<MemoryRouter initialEntries={[route ?? (role === 'CAJERO' ? '/cajero/inventario' : '/admin/inventario')]}>
    <AuthProvider><App /></AuthProvider>
  </MemoryRouter>);
}

function handleRead(url: string) {
  if (url === '/v1/catalog/campus') {
    return [{ id: 'campus', nombre: 'Campus', cafeterias: [{ id: cafeteria, nombre: 'Cafetería Central' }] }];
  }
  if (url === '/v1/auth/users/me') return { id: 'usuario', email: 'personal@test.cl' };
  if (url === path || url.startsWith(path + '?')) {
    const q = new URL(url, 'http://test').searchParams.get('q');
    const content = !q || offer.productoNombre.toLowerCase().includes(q.toLowerCase()) ? [offer] : [];
    return { content, totalElements: content.length, number: 0, totalPages: content.length };
  }
  throw new ApiRequestError(403, 'Sin acceso', 'Tu asignación no permite consultar esta cafetería.');
}

async function openForm() {
  fireEvent.click(await screen.findByRole('button', { name: 'Ajustar Café' }));
  return screen.getByLabelText('Cantidad a sumar o restar');
}
function save(value: string) {
  fireEvent.change(screen.getByLabelText('Cantidad a sumar o restar'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar ajuste' }));
}

function stockFigures() {
  const row = within(screen.getByRole('row', { name: /Café/ }));
  return row.getAllByRole('cell').slice(1, 5).map(cell => Number(cell.textContent));
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  offer = { ...original };
  vi.mocked(connectCatalogStockStream).mockImplementation(options => { stream = options; return unsubscribe; });
  vi.mocked(request).mockImplementation(async (url, init) => {
    if (url !== write) return handleRead(url);
    const body = JSON.parse(String(init?.body));
    offer = { ...offer, stock: offer.stock + body.cantidad, version: offer.version + 1 };
    return { stockActual: offer.stock };
  });
});
afterEach(cleanup);

it.each(['CAJERO', 'ADMIN_CAFETERIA'] as const)('permite consultar y ajustar solo la cafetería de %s', async role => {
  setup(role);
  await openForm();
  expect(stockFigures()).toEqual([6, 4, 10, 3]);
  save('-2');
  await screen.findByText('Ajuste registrado.');
  await waitFor(() => expect(stockFigures()).toEqual([4, 4, 8, 4]));
  expect(posts()).toHaveLength(1);
  expect(JSON.parse(String(posts()[0][1]?.body))).toEqual({ cantidad: -2, motivo: 'REPOSICION', version: 3 });
  expect((posts()[0][1]?.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^[\da-f-]{36}$/i);
  expect(stream.cafeteriaIds).toEqual([cafeteria]);
});

it('muestra la cafetería asignada en el inventario del cajero', async () => {
  setup('CAJERO');
  expect(await screen.findByText('Cafetería asignada: Cafetería Central')).toBeTruthy();
});

it('abre y enfoca el ajuste de stock mientras el inventario se actualiza', async () => {
  setup('CAJERO');
  const adjust = await screen.findByRole<HTMLButtonElement>('button', { name: 'Ajustar Café' });
  vi.mocked(request).mockImplementationOnce(() => new Promise(() => {}));
  act(() => stream.onReconnect());

  expect(adjust.disabled).toBe(false);
  adjust.focus();
  fireEvent.click(adjust);
  expect(adjust.getAttribute('aria-expanded')).toBe('true');
  const form = screen.getByRole('form', { name: 'Ajustar stock de Café' });
  expect(form.compareDocumentPosition(screen.getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText('Cantidad a sumar o restar'));

  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.queryByRole('form', { name: 'Ajustar stock de Café' })).toBeNull();
  expect(adjust.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(adjust);
});

it.each(['CLIENTE', 'SUPER_ADMIN'] as const)('restringe la ruta para %s', async role => {
  setup(role, cafeteria, '/cajero/inventario');
  await waitFor(() => expect(screen.queryByText('Consultando inventario…')).toBeNull());
  expect(get()).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Ajustar Café' })).toBeNull();
  expect(connectCatalogStockStream).not.toHaveBeenCalled();
});

it('oculta controles y no suscribe el socket si el servidor rechaza la cafetería del token', async () => {
  setup('CAJERO', 'otra');
  expect((await screen.findByRole('alert')).textContent).toMatch(/asignación/);
  expect(screen.queryByRole('table')).toBeNull();
  expect(connectCatalogStockStream).not.toHaveBeenCalled();
  expect(vi.mocked(request).mock.calls.map(([url]) => url)).toEqual(['/v1/catalog/cafeterias/otra/ofertas?page=0&size=20']);
});

it('sin asignación no consulta datos ni ofrece acciones', () => {
  setup('CAJERO', null);
  expect(screen.getByText(/no tiene una cafetería asignada/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('valida cantidad y stock comprometido y busca productos en el servidor', async () => {
  setup('CAJERO');
  const qtyInput = await openForm();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar ajuste' }));
  expect(screen.getByRole('alert').textContent).toBe('Ingresa la cantidad a sumar o restar.');
  expect(qtyInput.getAttribute('aria-invalid')).toBe('true');

  fireEvent.change(qtyInput, { target: { value: '1' } });
  expect(qtyInput.getAttribute('aria-invalid')).toBe('false');
  expect(screen.queryByRole('alert')).toBeNull();

  for (const quantity of ['0', '0.5', '10001']) {
    save(quantity);
    expect(screen.getByRole('alert').textContent).toMatch(/entero distinto de cero/);
    expect(qtyInput.getAttribute('aria-invalid')).toBe('true');
  }
  save('-7');
  expect(screen.getByRole('alert').textContent).toMatch(/reservadas están comprometidas/);
  expect(posts()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'té' } });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
  expect(await screen.findByText('Sin coincidencias para la búsqueda.')).toBeTruthy();
  expect(get()[get().length - 1][0]).toContain('q=t%C3%A9');
});

it.each([
  ['VERSION_CONFLICTO', 'El inventario cambió desde que abriste el ajuste.'],
  ['STOCK_NEGATIVO', 'El ajuste supera el stock disponible; las reservas pendientes se conservan.'],
])('muestra %s y vuelve a leer antes de permitir otro ajuste', async (code, detail) => {
  setup('CAJERO');
  await openForm();
  vi.mocked(request).mockImplementation(async url => {
    if (url !== write) return handleRead(url);
    offer = { ...offer, stock: 2, reservadas: 8, version: 4 };
    throw new ApiRequestError(409, 'Conflicto', detail, null, null, [], code);
  });
  save('-3');
  expect(await screen.findByText(content => content.startsWith(detail))).toBeTruthy();
  await waitFor(() => expect(stockFigures()).toEqual([2, 8, 10, 4]));
  expect(screen.queryByRole('button', { name: 'Guardar ajuste' })).toBeNull();
  expect(posts()).toHaveLength(1);
});

it('reconcilia eventos y reconexión por HTTP, descarta versiones repetidas o antiguas y cancela la suscripción', async () => {
  const { unmount } = setup('CAJERO');
  await screen.findByRole('table');
  await waitFor(() => expect(connectCatalogStockStream).toHaveBeenCalledTimes(1));
  const initialReads = get().length;
  const event = (version: number, cafeteriaId = cafeteria) => ({
    eventType: 'catalog.stock.actualizado.v1', eventId: String(version),
    payload: { ofertaId: 'cafe', stockActual: 2, version, cafeteriaId },
  });
  act(() => stream.onStockEvent(event(5, 'otra')));
  expect(get()).toHaveLength(initialReads);
  offer = { ...offer, stock: 2, reservadas: 8, version: 5 };
  act(() => stream.onStockEvent(event(5)));
  await waitFor(() => expect(stockFigures()).toEqual([2, 8, 10, 5]));
  act(() => { stream.onStockEvent(event(5)); stream.onStockEvent(event(4)); });
  expect(get()).toHaveLength(initialReads + 1);
  offer = { ...offer, stock: 7, reservadas: 0, version: 7 };
  act(() => stream.onReconnect());
  await waitFor(() => expect(stockFigures()).toEqual([7, 0, 7, 7]));
  unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('conserva la intención de ajuste tras perder la respuesta y vuelve a leer al recuperar la conexión', async () => {
  setup('CAJERO');
  await openForm();
  vi.mocked(request).mockRejectedValueOnce(new Error('sin respuesta'));
  save('2');
  expect((await screen.findByRole('alert')).textContent).toMatch(/reintentar/);
  save('2');
  await waitFor(() => expect(stockFigures()).toEqual([8, 4, 12, 4]));
  const keys = posts().map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);

  vi.mocked(request).mockRejectedValueOnce(new Error('sin conexión'));
  act(() => stream.onReconnect());
  expect((await screen.findByRole('alert')).textContent).toMatch(/consultar el inventario/);
  expect(unsubscribe).not.toHaveBeenCalled();
  act(() => stream.onReconnect());
  await waitFor(() => expect(stockFigures()).toEqual([8, 4, 12, 4]));
});
