// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { AuthProvider } from '../contexts/AuthContext';
import type { AdminUser } from '../services/adminUsers';
import { ApiRequestError, request } from '../services/httpClient';
import type { UserRole } from '../utils/jwt';

vi.mock('../config/env', () => ({
  env: { appTitle: 'CloudCoffee Test', apiBaseUrl: 'http://localhost:18080' },
}));

vi.mock('../services/httpClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/httpClient')>()),
  request: vi.fn(),
}));

const currentUserId = '99999999-9999-4999-8999-999999999999';
const cafeteriaId = '44444444-4444-4444-8444-444444444444';
const secondCafeteriaId = '55555555-5555-4555-8555-555555555555';
const inactiveCafeteriaId = '66666666-6666-4666-8666-666666666666';
const cashierId = '22222222-2222-4222-8222-222222222222';

function createTestJwt(role: UserRole, assignedCafeteriaId?: string): string {
  const header = btoa(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = btoa(JSON.stringify({
    sub: currentUserId,
    role,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...(assignedCafeteriaId ? { cafeteriaId: assignedCafeteriaId } : {}),
  }));
  return `${header}.${payload}.signature`;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider><App /></AuthProvider>
    </MemoryRouter>,
  );
}

function pageOf(content: AdminUser[]) {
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

function cashier(overrides: Partial<AdminUser> = {}): AdminUser {
  return {
    usuarioId: cashierId,
    email: 'cajera@cloudcoffee.cl',
    nombre: 'Ana',
    apellido: 'Cajera',
    telefono: '+56911111111',
    rol: 'CAJERO',
    cafeteriaId,
    estado: 'activa',
    creadoAt: '2026-11-01T12:00:00Z',
    actualizadoAt: '2026-11-28T12:00:00Z',
    version: 3,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('gestión administrativa de usuarios (INT2-132)', () => {
  it('SUPER_ADMIN busca, invita, reasigna y desactiva con confirmación y actualización del listado', async () => {
    localStorage.setItem('accessToken', createTestJwt('SUPER_ADMIN'));
    let users = [
      cashier(),
      cashier({
        usuarioId: 'admin-retirada',
        rol: 'ADMIN_CAFETERIA',
        email: 'admin.retirada@cloudcoffee.cl',
        cafeteriaId: inactiveCafeteriaId,
      }),
    ];

    vi.mocked(request).mockImplementation((path: string, options?: RequestInit) => {
      const method = options?.method ?? 'GET';
      if (path === '/v1/auth/users/me') {
        return Promise.resolve({
          id: currentUserId,
          email: 'super@cloudcoffee.cl',
          nombre: 'Super',
          apellido: 'Admin',
          telefono: null,
          rol: 'SUPER_ADMIN',
        });
      }
      if (path.startsWith('/v1/catalog/admin/cafeterias?')) {
        const page = Number(new URLSearchParams(path.split('?')[1]).get('page'));
        const content = page === 0 ? [
          { cafeteriaId, campusId: 'campus-1', nombre: 'Central', estadoOperativo: 'OPEN', activa: true, bajaAt: null, version: 1 },
          { cafeteriaId: secondCafeteriaId, campusId: 'campus-1', nombre: 'Norte', estadoOperativo: 'OPEN', activa: true, bajaAt: null, version: 1 },
        ] : [
          { cafeteriaId: inactiveCafeteriaId, campusId: 'campus-1', nombre: 'Antigua', estadoOperativo: 'CLOSED', activa: false, bajaAt: '2026-11-27', version: 2 },
        ];
        return Promise.resolve({ content, number: page, size: 100, totalElements: 3,
          totalPages: 2, first: page === 0, last: page === 1 });
      }
      if (path.startsWith('/v1/auth/admin/usuarios?')) return Promise.resolve(pageOf(users));
      if (path === '/v1/auth/admin/personal' && method === 'POST') {
        const headers = new Headers(options?.headers);
        expect(headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/i);
        const body = JSON.parse(String(options?.body)) as Record<string, string>;
        expect(body).not.toHaveProperty('password');
        users = [...users, cashier({ usuarioId: 'new-user', email: body.email, nombre: body.nombre, apellido: body.apellido, estado: 'pendiente_activacion' })];
        return Promise.resolve(users.at(-1));
      }
      if (path === `/v1/auth/admin/usuarios/${cashierId}/asignacion` && method === 'PUT') {
        users = [cashier({ cafeteriaId: secondCafeteriaId, version: 4 })];
        return Promise.resolve(users[0]);
      }
      if (path === `/v1/auth/admin/usuarios/${cashierId}/desactivar` && method === 'POST') {
        users = [cashier({ estado: 'inactiva', version: 4 })];
        return Promise.resolve(users[0]);
      }
      return Promise.reject(new Error(`Ruta no esperada: ${method} ${path}`));
    });

    renderAt('/superadmin/usuarios');
    expect(await screen.findByText('cajera@cloudcoffee.cl')).toBeTruthy();
    expect(await screen.findByText('Cafetería: Central')).toBeTruthy();
    expect(screen.getByText('Cafetería: Antigua')).toBeTruthy();
    expect(screen.queryByText(`Cafetería: ${cafeteriaId}`)).toBeNull();
    expect(screen.queryByText(`Cafetería: ${inactiveCafeteriaId}`)).toBeNull();

    fireEvent.change(screen.getByLabelText('Buscar por nombre o correo'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'CAJERO' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    await waitFor(() => expect(vi.mocked(request)).toHaveBeenCalledWith(
      expect.stringContaining('q=Ana'), expect.anything(),
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Invitar personal' }));
    expect(screen.queryByRole('option', { name: 'Antigua' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'nuevo@cloudcoffee.cl' } });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Nuevo' } });
    fireEvent.change(screen.getByLabelText('Apellido'), { target: { value: 'Cajero' } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '+56922222222' } });
    fireEvent.change(screen.getByLabelText('Cafetería'), { target: { value: cafeteriaId } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));
    expect(await screen.findByText(/Invitación creada/)).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Cambiar cafetería' })[0]);
    fireEvent.change(screen.getByLabelText('Nueva cafetería'), { target: { value: secondCafeteriaId } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar reasignación' }));
    expect(await screen.findByText(/sesiones anteriores fueron revocadas/)).toBeTruthy();
    expect(await screen.findByText('Cafetería: Norte')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Desactivar' })[0]);
    expect(screen.getByRole('heading', { name: '¿Desactivar esta cuenta?' })).toBeTruthy();
    expect(screen.getByText(/sesiones activas serán revocadas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sí, desactivar' }));
    expect(await screen.findByText('Inactiva')).toBeTruthy();
  });

  it('ADMIN_CAFETERIA queda limitado a cajeros propios y conserva el formulario ante correo duplicado', async () => {
    localStorage.setItem('accessToken', createTestJwt('ADMIN_CAFETERIA', cafeteriaId));

    vi.mocked(request).mockImplementation((path: string, options?: RequestInit) => {
      if (path === '/v1/auth/users/me') {
        return Promise.resolve({ id: currentUserId, email: 'admin@cloudcoffee.cl', nombre: 'Admin', apellido: 'Central', telefono: null, rol: 'ADMIN_CAFETERIA' });
      }
      if (path === `/v1/catalog/cafeterias/${cafeteriaId}/ofertas`) return Promise.resolve([]);
      if (path === `/v1/catalog/cafeterias/${cafeteriaId}`) {
        return Promise.resolve({ cafeteriaId, nombre: 'Central' });
      }
      if (path.startsWith('/v1/auth/admin/usuarios?')) {
        expect(path).toContain('rol=CAJERO');
        expect(path).toContain(`cafeteriaId=${cafeteriaId}`);
        return Promise.resolve(pageOf([cashier()]));
      }
      if (path === '/v1/auth/admin/personal' && options?.method === 'POST') {
        return Promise.reject(new ApiRequestError(409, 'Conflicto', 'Correo ocupado', null, null, [], 'EMAIL_YA_REGISTRADO'));
      }
      return Promise.reject(new Error(`Ruta no esperada: ${path}`));
    });

    renderAt('/admin/personal');
    expect(await screen.findByRole('heading', { name: 'Cajeros de mi cafetería' })).toBeTruthy();
    expect(screen.getByText('Cafetería asignada: Central · 0 ofertas')).toBeTruthy();
    expect(await screen.findByText('Cafetería: Central')).toBeTruthy();
    expect(screen.queryByText(new RegExp(cafeteriaId))).toBeNull();
    expect(screen.queryByLabelText('Rol')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dar de baja' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cambiar cafetería' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Invitar personal' }));
    expect(screen.getByDisplayValue('Central').getAttribute('readonly')).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'duplicado@cloudcoffee.cl' } });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Apellido'), { target: { value: 'Duplicada' } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '+56933333333' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Ya existe una cuenta');
    expect((screen.getByLabelText('Correo electrónico') as HTMLInputElement).getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByLabelText('Correo electrónico') as HTMLInputElement).value).toBe('duplicado@cloudcoffee.cl');
  });

  it('valida teléfono obligatorio y formato al invitar personal, y mapea errores 400 por campo', async () => {
    localStorage.setItem('accessToken', createTestJwt('ADMIN_CAFETERIA', cafeteriaId));

    vi.mocked(request).mockImplementation((path: string, options?: RequestInit) => {
      if (path === '/v1/auth/users/me') {
        return Promise.resolve({ id: currentUserId, email: 'admin@cloudcoffee.cl', nombre: 'Admin', apellido: 'Central', telefono: null, rol: 'ADMIN_CAFETERIA' });
      }
      if (path === `/v1/catalog/cafeterias/${cafeteriaId}/ofertas`) return Promise.resolve([]);
      if (path.startsWith('/v1/auth/admin/usuarios?')) return Promise.resolve(pageOf([cashier()]));
      if (path === '/v1/auth/admin/personal' && options?.method === 'POST') {
        return Promise.reject(
          new ApiRequestError(400, 'Datos inválidos', 'La solicitud contiene datos inválidos.', null, null, [
            { field: 'telefono', message: 'El teléfono no tiene un formato válido.' },
          ]),
        );
      }
      return Promise.reject(new Error(`Ruta no esperada: ${path}`));
    });

    renderAt('/admin/personal');
    await screen.findByRole('heading', { name: 'Cajeros de mi cafetería' });
    fireEvent.click(screen.getByRole('button', { name: 'Invitar personal' }));

    const emailInput = screen.getByLabelText('Correo electrónico') as HTMLInputElement;
    const nombreInput = screen.getByLabelText('Nombre') as HTMLInputElement;
    const apellidoInput = screen.getByLabelText('Apellido') as HTMLInputElement;
    const phoneInput = screen.getByLabelText('Teléfono') as HTMLInputElement;

    fireEvent.change(emailInput, { target: { value: 'cajero@cloudcoffee.cl' } });
    fireEvent.change(nombreInput, { target: { value: 'Luis' } });
    fireEvent.change(apellidoInput, { target: { value: 'Rojas' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));

    expect(phoneInput.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('El teléfono es obligatorio.')).toBeTruthy();

    fireEvent.change(phoneInput, { target: { value: 'letras' } });
    expect(phoneInput.getAttribute('aria-invalid')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));
    expect(screen.getByText('Usa entre 6 y 20 caracteres: números, +, espacios, paréntesis o guiones.')).toBeTruthy();
    expect(vi.mocked(request).mock.calls.filter(([p]) => p === '/v1/auth/admin/personal')).toHaveLength(0);

    fireEvent.change(phoneInput, { target: { value: '+56912345678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));
    expect(await screen.findByText('El teléfono no tiene un formato válido.')).toBeTruthy();
    expect(phoneInput.getAttribute('aria-invalid')).toBe('true');
  });

  it('una cuenta CLIENTE no puede abrir la ruta de superadministración', async () => {
    localStorage.setItem('accessToken', createTestJwt('CLIENTE'));
    renderAt('/superadmin/usuarios');
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Usuarios y personal de la plataforma' })).toBeNull();
    });
    expect(vi.mocked(request)).not.toHaveBeenCalledWith(
      expect.stringContaining('/v1/auth/admin/usuarios'), expect.anything(),
    );
  });
});
