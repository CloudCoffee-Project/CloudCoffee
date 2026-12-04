// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CampusImageManager } from './CampusImageManager';
import { listAdminCampuses, uploadCampusImage } from '../services/cafeteriaAdmin';
vi.mock('../services/cafeteriaAdmin', () => ({ listAdminCampuses: vi.fn(), uploadCampusImage: vi.fn() }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it('guarda la fotografía en el campus seleccionado y muestra la imagen devuelta', async () => {
  const campus = { campusId: 'campus1', nombre: 'Campus Norte', direccion: null, activo: true, version: 1, bajaAt: null };
  const second = { ...campus, campusId: 'campus2', nombre: 'Campus Sur' };
  vi.mocked(listAdminCampuses).mockResolvedValue({
    content: [campus, second], number: 0, size: 100, totalPages: 1, totalElements: 2, first: true, last: true,
  });
  vi.mocked(uploadCampusImage).mockResolvedValue({ ...second, imagenUrl: '/campus.webp' });
  render(<CampusImageManager />);

  fireEvent.change(await screen.findByLabelText('Campus para imagen'), { target: { value: second.campusId } });
  const file = new File(['png'], 'campus.png', { type: 'image/png' });
  fireEvent.change(screen.getByLabelText('Fotografía'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar imagen' }));
  expect((await screen.findByAltText('Imagen actual de Campus Sur')).getAttribute('src')).toBe('/campus.webp');
  expect(uploadCampusImage).toHaveBeenCalledWith(second.campusId, file, expect.any(AbortSignal));
});
