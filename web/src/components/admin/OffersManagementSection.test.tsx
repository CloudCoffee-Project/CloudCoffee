// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OffersManagementSection } from './OffersManagementSection';

vi.mock('../../services/catalog', () => ({
  connectCatalogStockStream: () => () => undefined,
}));

vi.mock('../../services/offers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/offers')>();
  return {
    ...actual,
    readOffers: vi.fn(),
    readActiveOfferProducts: vi.fn(),
    createOffer: vi.fn(),
  };
});

afterEach(cleanup);

describe('Ofertas y Precios', () => {
  it('rechaza precios inválidos y conserva el formulario ante un conflicto del servidor', async () => {
    const offers = await import('../../services/offers');
    vi.mocked(offers.readOffers).mockResolvedValue({
      content: [],
      number: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
      first: true,
      last: true,
    });
    vi.mocked(offers.readActiveOfferProducts).mockResolvedValue({
      content: [{
        productoId: '22222222-2222-4222-8222-111111111111',
        categoriaId: '11111111-1111-4111-8111-111111111111',
        nombre: 'Espresso',
        descripcion: null,
        imagenUrl: null,
        activo: true,
        version: 1,
      }],
      number: 0,
      size: 100,
      totalElements: 1,
      totalPages: 1,
      first: true,
      last: true,
    });
    vi.mocked(offers.createOffer).mockRejectedValue(
      new (await import('../../services/httpClient')).ApiRequestError(
        409,
        'Conflicto',
        'La oferta cambió mientras la editabas.',
        '/problems/version-conflicto',
        null,
        [],
        'VERSION_CONFLICTO',
      ),
    );

    render(<MemoryRouter><OffersManagementSection cafeteriaId="44444444-4444-4444-8444-444444444444" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Crear oferta' }));
    fireEvent.change(screen.getByLabelText('Producto activo'), { target: { value: '22222222-2222-4222-8222-111111111111' } });
    fireEvent.change(screen.getByLabelText(/Precio CLP/i), { target: { value: '1500.50' } });
    fireEvent.change(screen.getByLabelText('Stock inicial'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar oferta' }));
    expect(await screen.findByText('El precio debe ser un entero CLP sin decimales ni puntos.')).toBeTruthy();
    expect((screen.getByLabelText(/Precio CLP/i) as HTMLInputElement).getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(screen.getByLabelText(/Precio CLP/i), { target: { value: '1500' } });
    expect((screen.getByLabelText(/Precio CLP/i) as HTMLInputElement).getAttribute('aria-invalid')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar oferta' }));
    await waitFor(() => {
      expect(screen.getByText('La oferta cambió mientras la editabas. Actualiza los datos y vuelve a intentarlo.')).toBeTruthy();
      expect((screen.getByLabelText(/Precio CLP/i) as HTMLInputElement).value).toBe('1500');
    });
  });

  it('mapea errores de validación del servidor por campo al crear oferta', async () => {
    const offers = await import('../../services/offers');
    const { ApiRequestError } = await import('../../services/httpClient');
    vi.mocked(offers.readOffers).mockResolvedValue({
      content: [],
      number: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
      first: true,
      last: true,
    });
    vi.mocked(offers.readActiveOfferProducts).mockResolvedValue({
      content: [{
        productoId: '22222222-2222-4222-8222-111111111111',
        categoriaId: '11111111-1111-4111-8111-111111111111',
        nombre: 'Espresso',
        descripcion: null,
        imagenUrl: null,
        activo: true,
        version: 1,
      }],
      number: 0,
      size: 100,
      totalElements: 1,
      totalPages: 1,
      first: true,
      last: true,
    });
    vi.mocked(offers.createOffer).mockRejectedValueOnce(
      new ApiRequestError(400, 'Datos inválidos', 'La solicitud contiene datos inválidos.', null, null, [
        { field: 'precio', message: 'El precio excede el límite permitido.' },
      ]),
    );

    render(<MemoryRouter><OffersManagementSection cafeteriaId="44444444-4444-4444-8444-444444444444" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Crear oferta' }));
    fireEvent.change(screen.getByLabelText('Producto activo'), { target: { value: '22222222-2222-4222-8222-111111111111' } });
    fireEvent.change(screen.getByLabelText(/Precio CLP/i), { target: { value: '1500' } });
    fireEvent.change(screen.getByLabelText('Stock inicial'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar oferta' }));

    expect(await screen.findByText('El precio excede el límite permitido.')).toBeTruthy();
    expect((screen.getByLabelText(/Precio CLP/i) as HTMLInputElement).getAttribute('aria-invalid')).toBe('true');
  });
});
