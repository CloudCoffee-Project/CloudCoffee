// src/app/(cliente)/_layout.tsx
//
// Navegación del rol cliente. INT4-145 había reemplazado el <Tabs> por un
// <Stack> para que el recorrido de compra (catálogo → carrito → checkout →
// pago → retiro) no quedara interrumpido por una barra fija. Esta iteración
// recupera la barra inferior, pero solo como atajo entre las pantallas de
// consulta: catálogo, carrito, mis compras, notificaciones, seguimientos y
// perfil. En los flujos largos (checkout, pago, QR, campus) la barra se oculta.
//
// El <Stack> sigue manejando la navegación y cada pantalla conserva su propio
// encabezado y su botón de volver. La barra es un componente aparte que se
// dibuja debajo del Stack y aporta el área segura inferior; por eso las
// pantallas que la muestran usan `edges={['top']}`.
//
// Las rutas internas no cambian: carrito, checkout, resultado-pago, qr-retiro,
// seguimientos, mis-compras, mis-seguimientos, notificaciones, perfil, campus,
// producto/[id], orden/[id] y pago/retorno. El layout del cajero NO se toca.

import { StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';

import { BarraNavegacionCliente } from '../../components/cliente/BarraNavegacionCliente';

export default function ClienteLayout() {
  return (
    <View style={styles.contenedor}>
      <View style={styles.stack}>
        <Stack screenOptions={{ headerShown: false }} />
      </View>
      <BarraNavegacionCliente />
    </View>
  );
}

const styles = StyleSheet.create({
  contenedor: {
    flex: 1,
  },
  stack: {
    flex: 1,
  },
});
