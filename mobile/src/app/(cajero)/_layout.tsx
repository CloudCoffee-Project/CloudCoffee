// src/app/(cajero)/_layout.tsx
//
// Navegación del rol cajero. <Stack> mantiene los flujos internos y una barra
// inferior idéntica en diseño a la del cliente ofrece Escanear QR, Stock,
// No Retirados y Perfil. Sin barra superior de acciones.
//
// El header nativo se apaga (headerShown: false) porque cada pantalla dibuja
// su propio encabezado. Expo Router registra automáticamente todas las rutas
// del grupo, así que no hace falta enumerarlas una por una.

import { StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';

import { BarraNavegacionCajero } from '../../components/cajero/BarraNavegacionCajero';

export default function CajeroLayout() {
  return (
    <View style={styles.contenedor}>
      <View style={styles.stack}>
        <Stack screenOptions={{ headerShown: false }} />
      </View>
      <BarraNavegacionCajero />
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
