// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { LoginPage } from './LoginPage';
import { AuthProvider } from '../contexts/AuthContext';
import { ApiRequestError, request } from '../services/httpClient';
import type { UserRole } from '../utils/jwt';

vi.mock('../config/env', () => ({
  env: { apiBaseUrl: 'http://localhost:18080', appTitle: 'CloudCoffee Test' },
}));

vi.mock('../services/httpClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/httpClient')>()),
  request: vi.fn(),
}));

function renderRoute(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
}

function createJwt(role: UserRole): string {
  const header = btoa(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = btoa(
    JSON.stringify({
      sub: '11111111-1111-4111-8111-111111111111',
      role,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  );
  return `${header}.${payload}.signature`;
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('páginas de autenticación web', () => {
  describe('RegisterPage', () => {
    it('marca el campo teléfono con aria-invalid cuando contiene letras sin llamar al servidor y limpia al corregir', () => {
      renderRoute('/registro');

      fireEvent.change(screen.getByLabelText('Nombre *'), { target: { value: 'Ana' } });
      fireEvent.change(screen.getByLabelText('Apellido *'), { target: { value: 'Pérez' } });
      fireEvent.change(screen.getByLabelText('Correo Institucional *'), { target: { value: 'ana@alu.uct.cl' } });
      const phoneInput = screen.getByLabelText('Teléfono *') as HTMLInputElement;
      fireEvent.change(phoneInput, { target: { value: 'abc12345' } });
      fireEvent.change(screen.getByLabelText('Contraseña *'), { target: { value: 'CafeDemo123!' } });
      fireEvent.change(screen.getByLabelText('Confirmar contraseña *'), { target: { value: 'CafeDemo123!' } });

      fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));

      expect(request).not.toHaveBeenCalled();
      expect(phoneInput.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText('Usa entre 6 y 20 caracteres: números, +, espacios, paréntesis o guiones.')).toBeTruthy();

      fireEvent.change(phoneInput, { target: { value: '+56 9 1234 5678' } });
      expect(phoneInput.getAttribute('aria-invalid')).toBe('false');
    });

    it('mapea errores 400 del backend al campo correspondiente sin confundir menciones de email con 409', async () => {
      vi.mocked(request)
        .mockRejectedValueOnce(
          new ApiRequestError(
            400,
            'Datos inválidos',
            'La solicitud contiene datos inválidos.',
            null,
            null,
            [{ field: 'telefono', message: 'El teléfono no tiene un formato válido según el servidor.' }],
          ),
        )
        .mockRejectedValueOnce(
          new ApiRequestError(400, 'Datos inválidos', 'El campo email o teléfono no cumple el formato.'),
        )
        .mockRejectedValueOnce(
          new ApiRequestError(409, 'Correo ya registrado', 'Ya existe una cuenta.', '/problems/email-ya-registrado'),
        );

      renderRoute('/registro');

      fireEvent.change(screen.getByLabelText('Nombre *'), { target: { value: 'Ana' } });
      fireEvent.change(screen.getByLabelText('Apellido *'), { target: { value: 'Pérez' } });
      const emailInput = screen.getByLabelText('Correo Institucional *') as HTMLInputElement;
      fireEvent.change(emailInput, { target: { value: 'ana@alu.uct.cl' } });
      const phoneInput = screen.getByLabelText('Teléfono *') as HTMLInputElement;
      fireEvent.change(phoneInput, { target: { value: '+56912345678' } });
      fireEvent.change(screen.getByLabelText('Contraseña *'), { target: { value: 'CafeDemo123!' } });
      fireEvent.change(screen.getByLabelText('Confirmar contraseña *'), { target: { value: 'CafeDemo123!' } });

      fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));
      expect(await screen.findByText('El teléfono no tiene un formato válido según el servidor.')).toBeTruthy();
      expect(phoneInput.getAttribute('aria-invalid')).toBe('true');

      fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));
      expect(await screen.findByText('El campo email o teléfono no cumple el formato.')).toBeTruthy();
      expect(screen.queryByText(/ya se encuentra registrado/)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));
      expect(await screen.findByText('Ese correo ya se encuentra registrado.')).toBeTruthy();
      expect(emailInput.getAttribute('aria-invalid')).toBe('true');
    });

    it('recorta espacios en datos de contacto y muestra confirmación con ortografía correcta', async () => {
      vi.mocked(request).mockResolvedValueOnce({ id: 'u1' });

      renderRoute('/registro');

      fireEvent.change(screen.getByLabelText('Nombre *'), { target: { value: '  Ana  ' } });
      fireEvent.change(screen.getByLabelText('Apellido *'), { target: { value: '  Pérez  ' } });
      fireEvent.change(screen.getByLabelText('Correo Institucional *'), { target: { value: '  ana@alu.uct.cl  ' } });
      fireEvent.change(screen.getByLabelText('Teléfono *'), { target: { value: '  +56912345678  ' } });
      fireEvent.change(screen.getByLabelText('Contraseña *'), { target: { value: ' CafeDemo123! ' } });
      fireEvent.change(screen.getByLabelText('Confirmar contraseña *'), { target: { value: ' CafeDemo123! ' } });

      fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));

      await waitFor(() => {
        expect(request).toHaveBeenCalledWith('/v1/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nombre: 'Ana',
            apellido: 'Pérez',
            email: 'ana@alu.uct.cl',
            telefono: '+56912345678',
            password: ' CafeDemo123! ',
          }),
        });
      });

      expect(screen.getByRole('status').textContent).toContain('¡Cuenta creada exitosamente!');
      expect(screen.getByRole('status').textContent).toContain('iniciar sesión.');
      expect(screen.getByRole('link', { name: 'Solicitar un nuevo enlace' }).getAttribute('href')).toBe(
        '/verificar-correo?email=ana%40alu.uct.cl',
      );
    });
  });

  describe('LoginPage', () => {
    it('valida campos individualmente, recorta el correo y mapea errores 400 del servidor', async () => {
      vi.mocked(request).mockRejectedValueOnce(
        new ApiRequestError(400, 'Datos inválidos', 'La solicitud contiene datos inválidos.', null, null, [
          { field: 'email', message: 'El correo debe ser válido.' },
        ]),
      );

      renderRoute('/login');

      const emailInput = screen.getByLabelText('Correo Institucional') as HTMLInputElement;
      const passwordInput = screen.getByLabelText('Contraseña') as HTMLInputElement;

      fireEvent.click(screen.getByRole('button', { name: 'Iniciar Sesión' }));
      expect(request).not.toHaveBeenCalled();
      expect(emailInput.getAttribute('aria-invalid')).toBe('true');
      expect(passwordInput.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText('Ingresa tu correo electrónico.')).toBeTruthy();
      expect(screen.getByText('Ingresa tu contraseña.')).toBeTruthy();

      fireEvent.change(emailInput, { target: { value: '  ana@alu.uct.cl  ' } });
      fireEvent.change(passwordInput, { target: { value: 'Secreta123!' } });
      fireEvent.click(screen.getByRole('button', { name: 'Iniciar Sesión' }));

      await waitFor(() => {
        expect(request).toHaveBeenCalledWith('/v1/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'ana@alu.uct.cl',
            password: 'Secreta123!',
          }),
        });
      });
      expect(await screen.findByText('El correo debe ser válido.')).toBeTruthy();
      expect(emailInput.getAttribute('aria-invalid')).toBe('true');
    });

    it.each([
      ['ADMIN_CAFETERIA', '/admin'],
      ['SUPER_ADMIN', '/superadmin'],
    ] as const)('redirige a %s hacia %s tras iniciar sesión', async (role, expectedPath) => {
      vi.mocked(request).mockResolvedValueOnce({
        accessToken: createJwt(role),
        refreshToken: 'refresh-1',
      });

      render(
        <MemoryRouter initialEntries={['/login']}>
          <AuthProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/admin" element={<h1>Panel Admin Destino</h1>} />
              <Route path="/superadmin" element={<h1>Panel Superadmin Destino</h1>} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>,
      );

      fireEvent.change(screen.getByLabelText('Correo Institucional'), { target: { value: 'staff@cloudcoffee.cl' } });
      fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'ClaveSegura123!' } });
      fireEvent.click(screen.getByRole('button', { name: 'Iniciar Sesión' }));

      const expectedHeading = expectedPath === '/admin' ? 'Panel Admin Destino' : 'Panel Superadmin Destino';
      expect(await screen.findByRole('heading', { name: expectedHeading })).toBeTruthy();
    });
  });

  describe('AccountActivationPage', () => {
    it('informa si falta el token de activación', () => {
      renderRoute('/activar-cuenta');
      expect(screen.getByRole('alert').textContent).toContain('Falta el token de activación');
      expect(screen.queryByLabelText('Nueva contraseña')).toBeNull();
    });

    it('valida contraseña, activa cuenta y maneja TOKEN_ACTIVACION_INVALIDO y ESTADO_INVALIDO', async () => {
      vi.mocked(request)
        .mockRejectedValueOnce(
          new ApiRequestError(409, 'Estado inválido', 'La cuenta está dada de baja.', null, null, [], 'ESTADO_INVALIDO'),
        )
        .mockRejectedValueOnce(
          new ApiRequestError(
            400,
            'Token inválido',
            'El enlace expiró.',
            '/problems/token-activacion-invalido',
            null,
            [],
            'TOKEN_ACTIVACION_INVALIDO',
          ),
        )
        .mockResolvedValueOnce({
          usuarioId: 'u1',
          email: 'cajera@cloudcoffee.cl',
          rol: 'CAJERO',
        });

      renderRoute('/activar-cuenta?token=token-invitacion-1');

      const passwordInput = screen.getByLabelText('Nueva contraseña') as HTMLInputElement;
      const confirmInput = screen.getByLabelText('Confirmar contraseña') as HTMLInputElement;

      fireEvent.change(passwordInput, { target: { value: 'corta' } });
      fireEvent.change(confirmInput, { target: { value: 'otra' } });
      fireEvent.click(screen.getByRole('button', { name: 'Activar cuenta' }));

      expect(request).not.toHaveBeenCalled();
      expect(passwordInput.getAttribute('aria-invalid')).toBe('true');
      expect(confirmInput.getAttribute('aria-invalid')).toBe('true');

      fireEvent.change(passwordInput, { target: { value: 'ClaveSegura2026' } });
      fireEvent.change(confirmInput, { target: { value: 'ClaveSegura2026' } });
      fireEvent.click(screen.getByRole('button', { name: 'Activar cuenta' }));

      expect((await screen.findByRole('alert')).textContent).toContain('dada de baja');

      fireEvent.click(screen.getByRole('button', { name: 'Activar cuenta' }));
      expect((await screen.findByRole('alert')).textContent).toContain('expiró o ya fue utilizado');
      expect(screen.queryByLabelText('Nueva contraseña')).toBeNull();

      cleanup();
      renderRoute('/activar-cuenta?token=token-invitacion-2');
      fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: 'ClaveSegura2026' } });
      fireEvent.change(screen.getByLabelText('Confirmar contraseña'), { target: { value: 'ClaveSegura2026' } });
      fireEvent.click(screen.getByRole('button', { name: 'Activar cuenta' }));

      expect(await screen.findByText(/Tu cuenta fue activada/)).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Iniciar sesión' }).getAttribute('href')).toBe('/login');
    });
  });
});
