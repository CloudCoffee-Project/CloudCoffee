// src/app/(cajero)/_layout.tsx
//
// Navegación del rol cajero (INT4-146). Antes acá había un <Tabs> con Pedidos,
// Escanear QR, Stock, No Retirados y Perfil: una barra inferior fija que
// tapaba contenido en el celular y que obligaba a saltar entre flujos que
// en realidad son una secuencia (pedido → escaneo → entrega). Ahora es un
// <Stack>, igual que el cliente: cada pantalla ofrece su propia acción para
// avanzar y un "volver" explícito cuando tiene una pantalla previa.
//
// El header nativo se apaga (headerShown: false) porque cada pantalla dibuja
// su propio encabezado. Expo Router registra automáticamente todas las rutas
// del grupo, así que no hace falta enumerarlas una por una.
//
// Las rutas internas siguen siendo las mismas: escaner, stock, no-retirados,
// perfil y confirmacion-entrega. Lo que cambia es cómo se llega: desde la
// acción de la pantalla anterior y no desde la barra inferior.

import { Stack } from 'expo-router';

export default function CajeroLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
