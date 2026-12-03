// Datos puros de la barra inferior del rol CAJERO. Sin lógica de UI.
// Mismo estilo emoji y estructura visual que BarraNavegacionCliente.
import type { Href } from 'expo-router';

import { PROFILE_TAB_ICON } from '../navegacion/profileTabIcon';

export interface CajeroTab {
  /** Ruta destino dentro del grupo (cajero). */
  href: Href;
  /** Etiqueta visible debajo del ícono. */
  etiqueta: string;
  /** Emoji que representa la sección (mismo tipo de ícono que el cliente). */
  icono: string;
  /** testID del control para pruebas. */
  testID: string;
  /** Indica si la pestaña está activa para el pathname actual. */
  activo: (pathname: string) => boolean;
}

const esRuta =
  (ruta: string) =>
  (pathname: string): boolean =>
    pathname === ruta;

/** Orden: Inicio, Escanear QR, Stock, No Retirados, Perfil. */
export const CAJERO_TABS: readonly CajeroTab[] = [
  {
    href: '/(cajero)',
    etiqueta: 'Inicio',
    icono: '🏠',
    testID: 'barra-cajero-inicio',
    activo: (pathname) =>
      pathname === '' || pathname === '/' || pathname === '/(cajero)' || pathname === '/(cajero)/',
  },
  {
    href: '/(cajero)/escaner',
    etiqueta: 'Escanear QR',
    icono: '📷',
    testID: 'barra-cajero-escaner',
    activo: esRuta('/escaner'),
  },
  {
    href: '/(cajero)/stock',
    etiqueta: 'Stock',
    icono: '📦',
    testID: 'barra-cajero-stock',
    activo: esRuta('/stock'),
  },
  {
    href: '/(cajero)/no-retirados',
    etiqueta: 'No Retirados',
    icono: '⏳',
    testID: 'barra-cajero-no-retirados',
    activo: esRuta('/no-retirados'),
  },
  {
    href: '/(cajero)/perfil',
    etiqueta: 'Perfil',
    icono: PROFILE_TAB_ICON,
    testID: 'barra-cajero-perfil',
    activo: esRuta('/perfil'),
  },
];
