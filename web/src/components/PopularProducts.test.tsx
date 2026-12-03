// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { PopularProducts } from './PopularProducts';
import { getPopularProducts } from '../services/popularProducts';
vi.mock('../services/popularProducts', () => ({ getPopularProducts:vi.fn() }));
beforeEach(() => { localStorage.clear(); vi.resetAllMocks(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it('ofrece una tarjeta con imagen clicable sin controles si todos los productos caben', async () => {
  vi.mocked(getPopularProducts).mockResolvedValue([{id:'cafe',nombre:'Café',imagenUrl:'/cafe.png',descripcion:'Recién preparado',categoria:{id:'b',nombre:'Bebidas'}}]);
  render(<MemoryRouter><PopularProducts /></MemoryRouter>);
  const image = await screen.findByRole('img', {name:'Café'});
  expect(image.closest('a')?.getAttribute('href')).toBe('/catalogo/productos/cafe');
  expect(screen.getByText('#1')).toBeTruthy();
  expect(screen.queryByRole('button', {name:'Productos siguientes'})).toBeNull();
});
it('permite pausar y reanudar el carrusel cuando hay productos fuera de vista', async () => {
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(700);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300);
  vi.mocked(getPopularProducts).mockResolvedValue([
    {id:'cafe',nombre:'Café',imagenUrl:'/cafe.png',descripcion:'Recién preparado',categoria:{id:'b',nombre:'Bebidas'}},
    {id:'te',nombre:'Té',imagenUrl:'/te.png',descripcion:'Té negro',categoria:{id:'b',nombre:'Bebidas'}},
  ]);
  render(<MemoryRouter><PopularProducts /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', {name:'Pausar'}));
  expect(screen.getByRole('button', {name:'Productos siguientes'})).toBeTruthy();
  expect(screen.getByRole('button', {name:'Productos anteriores'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name:'Reproducir'}));
  expect(screen.getByRole('button', {name:'Pausar'})).toBeTruthy();
});
it('mantiene separado el placeholder de imagen de la insignia de posición', async () => {
  vi.mocked(getPopularProducts).mockResolvedValue([{id:'cafe',nombre:'Café',imagenUrl:null,descripcion:'Recién preparado',categoria:{id:'b',nombre:'Bebidas'}}]);
  render(<MemoryRouter><PopularProducts /></MemoryRouter>);
  const placeholder = await screen.findByRole('img', {name:'Sin foto de Café'});
  expect(placeholder.classList.contains('popular-rank')).toBe(false);
  expect(screen.getByText('#1').classList.contains('popular-rank')).toBe(true);
});
it('permite reintentar y muestra vacío cuando no hay órdenes pagadas', async () => {
  vi.mocked(getPopularProducts).mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
  render(<MemoryRouter><PopularProducts /></MemoryRouter>); await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', {name:'Reintentar'}));
  expect(await screen.findByRole('link', {name:'Explorar el catálogo →'})).toBeTruthy();
});
