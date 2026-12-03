// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CampusImageManager, ProductImageManager } from './ProductImageManager';
import { listAdminCampuses, uploadCampusImage } from '../services/cafeteriaAdmin';
import { listImageProducts, uploadProductImage } from '../services/productImages';
vi.mock('../services/productImages', () => ({ listImageProducts: vi.fn(), uploadProductImage: vi.fn(), catalogImageUrl: (value: string) => value }));
vi.mock('../services/cafeteriaAdmin', () => ({ listAdminCampuses: vi.fn(), uploadCampusImage: vi.fn() }));
const product = { id: 'cafe', nombre: 'Café americano', imagenUrl: null, estado: 'ACTIVE' };
beforeEach(() => { vi.clearAllMocks(); vi.mocked(listImageProducts).mockResolvedValue({ content: [product], number: 0, totalPages: 1 }); });
afterEach(cleanup);
it('carga una foto para el producto elegido y actualiza la imagen actual', async () => {
  vi.mocked(uploadProductImage).mockResolvedValue({ ...product, imagenUrl: '/v1/catalog/imagenes/imagen.png' });
  render(<ProductImageManager />); await screen.findByLabelText('Fotografía');
  const file = new File(['png'], 'cafe.png', { type: 'image/png' });
  fireEvent.change(screen.getByLabelText('Fotografía'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar imagen' }));
  await screen.findByText('Imagen guardada correctamente.');
  expect(uploadProductImage).toHaveBeenCalledWith('cafe', file, expect.any(AbortSignal));
  expect(screen.getByAltText('Imagen actual de Café americano').getAttribute('src')).toContain('imagen.png');
});
it('rechaza formatos no admitidos antes de enviar y limpia el error al elegir una imagen válida', async () => {
  render(<ProductImageManager />); await screen.findByLabelText('Fotografía');
  fireEvent.change(screen.getByLabelText('Fotografía'), { target: { files: [new File(['svg'], 'test.svg', { type: 'image/svg+xml' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar imagen' }));
  await screen.findByRole('alert'); expect(uploadProductImage).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Fotografía'), { target: { files: [new File(['png'], 'ok.png', { type: 'image/png' })] } });
  expect(screen.queryByRole('alert')).toBeNull();
});
it('permite reintentar la carga fallida sin borrar el archivo elegido', async () => {
  vi.mocked(uploadProductImage).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ ...product, imagenUrl: '/image.png' });
  render(<ProductImageManager />); await screen.findByLabelText('Fotografía');
  fireEvent.change(screen.getByLabelText('Fotografía'), { target: { files: [new File(['png'], 'cafe.png', { type: 'image/png' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar imagen' })); await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Guardar imagen' })); await screen.findByText('Imagen guardada correctamente.');
  await waitFor(() => expect(uploadProductImage).toHaveBeenCalledTimes(2));
});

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
