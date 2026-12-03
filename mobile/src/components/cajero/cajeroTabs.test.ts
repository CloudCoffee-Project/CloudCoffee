import { CAJERO_TABS } from './cajeroTabs';

describe('CAJERO_TABS', () => {
  it('define exactamente Inicio, Escanear QR, Stock, No Retirados y Perfil con emoji, en ese orden', () => {
    expect(CAJERO_TABS.map(({ etiqueta, icono, href }) => ({ etiqueta, icono, href }))).toEqual([
      { etiqueta: 'Inicio', icono: '🏠', href: '/(cajero)' },
      { etiqueta: 'Escanear QR', icono: '📷', href: '/(cajero)/escaner' },
      { etiqueta: 'Stock', icono: '📦', href: '/(cajero)/stock' },
      { etiqueta: 'No Retirados', icono: '⏳', href: '/(cajero)/no-retirados' },
      { etiqueta: 'Perfil', icono: '👤', href: '/(cajero)/perfil' },
    ]);
  });

  it('marca activo solo la pestaña cuya ruta coincide', () => {
    expect(CAJERO_TABS.map((item) => item.activo('/'))).toEqual([true, false, false, false, false]);
    expect(CAJERO_TABS.map((item) => item.activo('/stock'))).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    expect(CAJERO_TABS.map((item) => item.activo('/no-retirados'))).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
  });
});
