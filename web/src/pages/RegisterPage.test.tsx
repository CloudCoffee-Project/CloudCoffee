// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../services/httpClient';
import { RegisterPage } from './RegisterPage';

vi.mock('../services/httpClient', async original => ({
  ...await original<typeof import('../services/httpClient')>(),
  request: vi.fn(),
}));

afterEach(cleanup);

it('permite ver la contraseña sin enviar el formulario y conserva el flujo de verificación', async () => {
  vi.mocked(request).mockResolvedValue(undefined);
  render(<MemoryRouter><RegisterPage /></MemoryRouter>);

  fireEvent.change(screen.getByLabelText('Nombre *'), { target: { value: 'Clara' } });
  fireEvent.change(screen.getByLabelText('Apellido *'), { target: { value: 'Pérez' } });
  fireEvent.change(screen.getByLabelText('Correo Institucional *'), { target: { value: 'clara@example.test' } });
  fireEvent.change(screen.getByLabelText('Teléfono *'), { target: { value: '+56912345678' } });
  const password = screen.getByLabelText('Contraseña *');
  fireEvent.change(password, { target: { value: 'UnaClaveDePrueba' } });
  fireEvent.change(screen.getByLabelText('Confirmar contraseña *'), { target: { value: 'UnaClaveDePrueba' } });

  fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseña' }));
  expect(password.getAttribute('type')).toBe('text');
  fireEvent.click(screen.getByRole('button', { name: 'Ocultar contraseña' }));
  expect(password.getAttribute('type')).toBe('password');
  expect(request).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));
  expect(request).toHaveBeenCalledWith('/v1/auth/register', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({
      nombre: 'Clara', apellido: 'Pérez', email: 'clara@example.test', telefono: '+56912345678', password: 'UnaClaveDePrueba',
    }),
  }));
  expect((await screen.findByRole('status')).textContent).toContain('verificar tu correo');
  expect(screen.getByRole('link', { name: 'Solicitar un nuevo enlace' }).getAttribute('href'))
    .toBe('/verificar-correo?email=clara%40example.test');
});
