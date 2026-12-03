// Barra de navegación inferior del rol CAJERO. Diseño idéntico al de
// BarraNavegacionCliente; los datos salen de cajeroTabs.ts.
import { StyleSheet, Text, View } from 'react-native';
import type { ReactElement } from 'react';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Presionable } from '../Presionable';
import { tokens } from '../../theme/tokens';
import { CAJERO_TABS } from './cajeroTabs';

export function BarraNavegacionCajero(): ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[styles.barra, { paddingBottom: Math.max(insets.bottom, tokens.espaciado.md) }]}
      testID="barra-cajero"
    >
      {CAJERO_TABS.map((item) => {
        const activo = item.activo(pathname);

        return (
          <Presionable
            key={item.testID}
            style={styles.item}
            onPress={() => {
              if (!activo) router.navigate(item.href);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: activo }}
            accessibilityLabel={item.etiqueta}
            testID={item.testID}
          >
            <View style={styles.iconoContenedor}>
              <Text style={[styles.icono, activo ? styles.iconoActivo : null]}>{item.icono}</Text>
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
});
