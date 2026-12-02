// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { AuthProvider } from '../contexts/AuthContext';

vi.mock('../config/env', () => ({
  env: { apiBaseUrl: 'http://localhost:18080', appTitle: 'CloudCoffee' },
}));

const endpoint = '/v1/auth/users/me/baja';
const userId = '11111111-1111-4111-8111-111111111111';
const password = 'Mi clave actual!';
const fetcher = vi.fn<typeof fetch>();

function profilePage(role = 'CLIENTE') {
  const access = 'e30.' + btoa(JSON.stringify({ sub: userId, role, exp: Date.now() / 1000 + 600 })) + '.sig';
  localStorage.setItem('accessToken', access);
  localStorage.setItem('refreshToken', 'refresh');
  localStorage.setItem('cartItems', '[]');
  localStorage.setItem('cloudcoffee:campus', 'campus-1');
  sessionStorage.setItem('checkout:last-purchase', '{}');
  sessionStorage.setItem('checkout:pending-creation', '{}');
  sessionStorage.setItem('checkout:compra-1:confirmar', 'key');
  sessionStorage.setItem('otra-app', 'conservar');
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockResolvedValueOnce(Response.json({ id: userId, rol: role, email: 'ana@example.com', nombre: 'Ana', apellido: '', telefono: '' }));
  render(<MemoryRouter initialEntries={['/perfil']}><AuthProvider><App /></AuthProvider></MemoryRouter>);
  return access;
}

async function openConfirmation() {
  fireEvent.click(await screen.findByRole('button', { name: 'Eliminar mi cuenta' }));
  fireEvent.change(screen.getByLabelText('Contraseña actual'), { target: { value: password } });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar eliminación' }));
}

function problem(status: number, code: string, detail: string) {
  return new Response(JSON.stringify({ code, detail }), { status, headers: { 'Content-Type': 'application/problem+json' } });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  fetcher.mockReset();
});

it('cancelar descarta la contraseña y conserva la sesión sin solicitar la baja', async () => {
  profilePage();
  await openConfirmation();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem('refreshToken')).toBe('refresh');
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar mi cuenta' }));
  expect((screen.getByLabelText('Contraseña actual') as HTMLInputElement).value).toBe('');
  expect((screen.getByRole('button', { name: 'Confirmar eliminación' }) as HTMLButtonElement).disabled).toBe(true);
});

it.each(['CAJERO', 'ADMIN_CAFETERIA', 'SUPER_ADMIN'])('oculta la baja propia al personal con rol %s', async (role) => {
  profilePage(role);
  await screen.findByRole('form', { name: 'Datos del perfil' });
  expect(screen.queryByRole('button', { name: 'Eliminar mi cuenta' })).toBeNull();
});

it('espera el 204 autenticado antes de cerrar sesión y quitar los datos de esta web', async () => {
  const access = profilePage();
  await openConfirmation();
  let complete!: (response: Response) => void;
  fetcher.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  submit();
  expect(fetcher).toHaveBeenCalledTimes(2);
  const [url, init] = fetcher.mock.calls[1];
  expect(new URL(String(url)).pathname).toBe(endpoint);
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + access);
  expect(JSON.parse(String(init?.body))).toEqual({ passwordActual: password });
  expect(localStorage.getItem('accessToken')).toBe(access);
  expect(localStorage.getItem('cartItems')).toBe('[]');
  await act(async () => complete(new Response(null, { status: 204 })));
  await screen.findByText(/Tu cuenta fue eliminada/);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem('otra-app')).toBe('conservar');
});

it.each([
  [401, 'CONTRASENA_INCORRECTA', 'La contraseña actual no coincide.'],
  [409, 'COMPRAS_EN_CURSO', 'Hay 2 compras sin cerrar.'],
  [503, 'OPERACION_PENDIENTE', 'No se pudieron verificar tus compras.'],
] as const)('mantiene la intención de baja y permite reintentar tras %s', async (status, code, detail) => {
  const access = profilePage();
  await openConfirmation();
  fetcher.mockResolvedValueOnce(problem(status, code, detail));
  submit();
  expect((await screen.findByRole('alert')).textContent).toBe(detail);
  expect(localStorage.getItem('accessToken')).toBe(access);
  expect(sessionStorage.getItem('checkout:last-purchase')).toBe('{}');
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
  submit();
  await screen.findByText(/Tu cuenta fue eliminada/);
  expect(fetcher.mock.calls[2][1]?.body).toBe(fetcher.mock.calls[1][1]?.body);
});

it('una respuesta aceptada pero pendiente no anuncia éxito', async () => {
  const access = profilePage();
  await openConfirmation();
  fetcher.mockResolvedValueOnce(new Response(null, { status: 202 }));
  submit();
  expect((await screen.findByRole('alert')).textContent).toContain('No se pudo confirmar');
  expect(localStorage.getItem('accessToken')).toBe(access);
});

it('una sesión revocada lleva al login sin anunciar que se eliminó la cuenta', async () => {
  profilePage();
  await openConfirmation();
  fetcher.mockImplementation(async () => problem(401, 'NO_AUTORIZADO', 'Sesión revocada.'));
  submit();
  await screen.findByRole('heading', { name: 'Iniciar Sesión' });
  expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/v1/auth/users/me', endpoint, '/v1/auth/refresh',
  ]);
  expect(localStorage.getItem('refreshToken')).toBeNull();
  expect(screen.queryByText(/Tu cuenta fue eliminada/)).toBeNull();
});

it('marca aria-invalid en la contraseña cuando falla la baja y limpia el error al corregir', async () => {
  profilePage();
  await openConfirmation();
  fetcher.mockResolvedValueOnce(problem(401, 'CONTRASENA_INCORRECTA', 'La contraseña actual no coincide.'));
  submit();

  const passwordInput = screen.getByLabelText('Contraseña actual') as HTMLInputElement;
  expect((await screen.findByRole('alert')).textContent).toBe('La contraseña actual no coincide.');
  expect(passwordInput.getAttribute('aria-invalid')).toBe('true');

  fireEvent.change(passwordInput, { target: { value: 'NuevaClave!' } });
  expect(passwordInput.getAttribute('aria-invalid')).toBe('false');
  expect(screen.queryByRole('alert')).toBeNull();
});
