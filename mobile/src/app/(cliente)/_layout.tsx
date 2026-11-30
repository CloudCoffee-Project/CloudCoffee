// src/app/(cliente)/_layout.tsx
//
// Navegación del rol cliente (INT4-145). Antes acá había un <Tabs> con
// Catálogo, Carrito, Mis Compras y Perfil: una barra inferior fija que estaba en
// todas las pantallas, incluidas las del pago y el retiro, y que no ayudaba al
// recorrido de compra. Ahora es un <Stack>: cada pantalla ofrece su propia
// acción para avanzar y un "volver" explícito cuando tiene una pantalla previa.
//
// El header nativo se apaga (headerShown: false) porque cada pantalla dibuja su
// propio encabezado y su botón de volver con el estilo del rol cliente. Expo
// Router registra automáticamente todas las rutas del grupo, así que no hace
// falta enumerarlas una por una.
//
// Las rutas internas siguen siendo las mismas: carrito, checkout,
// resultado-pago, qr-retiro, seguimientos, mis-compras, mis-seguimientos,
// notificaciones, perfil, campus, producto/[id], orden/[id] y pago/retorno.
// Lo que cambia es cómo se llega: desde la acción de la pantalla anterior y no
// desde la barra inferior. El layout del cajero NO se toca.

import { Stack } from 'expo-router';

export default function ClienteLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
