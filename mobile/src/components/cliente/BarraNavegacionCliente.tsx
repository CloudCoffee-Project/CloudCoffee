// src/components/cliente/BarraNavegacionCliente.tsx
//
// Barra de navegación inferior del rol cliente. Reintroduce (de forma
// controlada) el menú fijo que INT4-145 había quitado: ahora conviven un
// <Stack> para los flujos largos (checkout, pago, retiro) y esta barra para
// saltar entre las secciones de consulta.
//
// Se muestra solo en las pantallas de navegación principal: catálogo, detalle
// de producto, carrito, mis compras, notificaciones, mis seguimientos y perfil.
// En checkout, pago, QR, campus y resultado de pago se oculta para no ofrecer
// atajos que interrumpan el recorrido de compra.
//
// La navegación usa `router.navigate` y no `push`: cambiar de sección no debe
// apilar una copia nueva de la misma pantalla en el historial. El estado activo
// sale de `usePathname`, y el badge del carrito de las unidades del contexto.
//
// El área segura inferior la aporta la propia barra, por eso las pantallas que
// la muestran usan `edges={['top']}` en su SafeAreaView.

import { StyleSheet, Text, View } from 'react-native';
import type { ReactElement } from 'react';
import { usePathname, useRouter } from 'expo-router';
import type { Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Presionable } from '../Presionable';
import { useCarrito } from '../../context/CarritoContext';
import { PROFILE_TAB_ICON } from '../navegacion/profileTabIcon';
import { tokens } from '../../theme/tokens';

interface ItemBarra {
  /** Ruta a la que navega el ítem. */
  href: Href;
  /** Texto visible debajo del ícono. */
  etiqueta: string;
  /** Emoji que representa la sección. */
  icono: string;
  /** testID del control, para las pruebas. */
  testID: string;
  /** Devuelve true cuando la sección está activa para el pathname actual. */
  activo: (pathname: string) => boolean;
  /** Si el ítem lleva el contador de unidades del carrito. */
  conBadge?: boolean;
}

// El detalle de producto vive dentro del flujo de catálogo: para la barra,
// seguir en Catálogo es lo que refleja el recorrido real.
const esCatalogo = (pathname: string): boolean =>
  pathname === '/' || pathname === '' || pathname.startsWith('/producto');

const esRuta =
  (ruta: string) =>
  (pathname: string): boolean =>
    pathname === ruta;

const ITEMS: ItemBarra[] = [
  {
    href: '/(cliente)',
    etiqueta: 'Catálogo',
    icono: '☕',
    testID: 'barra-cliente-catalogo',
    activo: esCatalogo,
  },
  {
    href: '/(cliente)/carrito',
    etiqueta: 'Carrito',
    icono: '🛒',
    testID: 'barra-cliente-carrito',
    activo: esRuta('/carrito'),
    conBadge: true,
  },
  {
    href: '/(cliente)/mis-compras',
    etiqueta: 'Mis compras',
    icono: '🛍️',
    testID: 'barra-cliente-mis-compras',
    activo: esRuta('/mis-compras'),
  },
  {
    href: '/(cliente)/notificaciones',
    etiqueta: 'Notificaciones',
    icono: '🔔',
    testID: 'barra-cliente-notificaciones',
    activo: esRuta('/notificaciones'),
  },
  {
    href: '/(cliente)/mis-seguimientos',
    etiqueta: 'Seguimientos',
    icono: '⭐',
    testID: 'barra-cliente-mis-seguimientos',
    activo: esRuta('/mis-seguimientos'),
  },
  {
    href: '/(cliente)/perfil',
    etiqueta: 'Perfil',
    icono: PROFILE_TAB_ICON,
    testID: 'barra-cliente-perfil',
    activo: esRuta('/perfil'),
  },
];

// Rutas donde la barra tiene sentido. Cualquier otra (checkout, pago, QR,
// campus, resultado) la oculta.
const RUTAS_CON_BARRA = [
  '/',
  '/carrito',
  '/mis-compras',
  '/notificaciones',
  '/mis-seguimientos',
  '/perfil',
];

/** Indica si la barra debe mostrarse en el pathname actual. */
export function barraVisibleEn(pathname: string): boolean {
  return RUTAS_CON_BARRA.includes(pathname) || pathname.startsWith('/producto');
}

export function BarraNavegacionCliente(): ReactElement | null {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { unidades } = useCarrito();

  if (!barraVisibleEn(pathname)) {
    return null;
  }

  return (
    <View
      style={[styles.barra, { paddingBottom: Math.max(insets.bottom, tokens.espaciado.md) }]}
      testID="barra-cliente"
    >
      {ITEMS.map((item) => {
        const activo = item.activo(pathname);
        const mostrarBadge = item.conBadge === true && unidades > 0;

        return (
          <Presionable
            key={item.testID}
            style={styles.item}
            onPress={() => {
              // Tocar la sección actual no debe apilar otra pantalla igual.
              if (!activo) router.navigate(item.href);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: activo }}
            accessibilityLabel={
              mostrarBadge ? `${item.etiqueta}, ${unidades} en el carrito` : item.etiqueta
            }
            testID={item.testID}
          >
            <View style={styles.iconoContenedor}>
              <Text style={[styles.icono, activo ? styles.iconoActivo : null]}>{item.icono}</Text>
              {mostrarBadge ? (
                <View style={styles.badge} testID={`${item.testID}-badge`}>
                  <Text style={styles.badgeTexto}>{unidades > 99 ? '99+' : unidades}</Text>
                </View>
              ) : null}
            </View>
            <Text
              style={[styles.etiqueta, activo ? styles.etiquetaActiva : null]}
              numberOfLines={1}
            >
              {item.etiqueta}
            </Text>
          </Presionable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  barra: {
    flexDirection: 'row',
    backgroundColor: tokens.colores.superficie,
    borderTopWidth: tokens.grosores.fino,
    borderTopColor: tokens.colores.bordeCalido,
    paddingTop: tokens.espaciado.md,
    paddingHorizontal: tokens.espaciado.xs,
    ...tokens.sombras.media,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.espaciado.xxs,
    paddingVertical: tokens.espaciado.xs,
  },
  iconoContenedor: {
    // Deja lugar al badge sin desplazar el ícono del centro.
    minHeight: tokens.tipografia.tamano.encabezado,
    justifyContent: 'center',
  },
  icono: {
    fontSize: tokens.tipografia.tamano.subtitulo,
    opacity: tokens.estados.tenue,
  },
  iconoActivo: {
    opacity: 1,
  },
  etiqueta: {
    fontSize: tokens.tipografia.tamano.pie,
    fontWeight: tokens.tipografia.peso.semibold,
    color: tokens.colores.textoNeutro,
  },
  etiquetaActiva: {
    color: tokens.colores.azul,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  badge: {
    position: 'absolute',
    top: -tokens.espaciado.xs,
    right: -tokens.espaciado.lg,
    minWidth: tokens.tipografia.tamano.destacado,
    height: tokens.tipografia.tamano.destacado,
    borderRadius: tokens.radios.pildora,
    paddingHorizontal: tokens.espaciado.xxs,
    backgroundColor: tokens.colores.azul,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeTexto: {
    color: tokens.colores.superficie,
    fontSize: tokens.tipografia.tamano.pie,
    fontWeight: tokens.tipografia.peso.negrita,
  },
});
