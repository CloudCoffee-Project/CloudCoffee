import { useCallback, useEffect, useState } from 'react';
import { Slot, useRouter, useSegments } from 'expo-router';
import type { Href } from 'expo-router';
import { StyleSheet, View, ActivityIndicator } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import BannerNotificacionPush from '../components/BannerNotificacionPush';
import SinCafeteriaAsignada from '../components/cajero/SinCafeteriaAsignada';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { CarritoProvider } from '../context/CarritoContext';
import { useCafeteriaActual } from '../hooks/useCafeteriaActual';
import { useNotificacionesPush } from '../hooks/useNotificacionesPush';
import type { NotificacionRecibida } from '../hooks/useNotificacionesPush';
import { useNotificacionesStock } from '../hooks/useNotificacionesStock';
import { leerCampusSeleccionado } from '../services/catalog';
import { getAccessToken } from '../services/httpClient';
import { connectWebSocket, disconnectWebSocket } from '../services/websocket';
import { cajeroSinCafeteria } from '../utils/sesionCajero';

function RootNavigator() {
  const { sesion, bootstrapping } = useAuth();
  const insets = useSafeAreaInsets();

  const segments = useSegments();
  const router = useRouter();

  // INT4-125: el campus es obligatorio para el rol cliente. Se relee al entrar
  // y al cambiar de ruta: guardar la sede en la pantalla de campus cambia la
  // ruta, así que una lectura vieja nunca puede devolver al usuario a campus.
  const [lecturaCampus, setLecturaCampus] = useState<{
    userId: string;
    ruta: string;
    tieneCampus: boolean;
  } | null>(null);
  const ruta = segments.join('/');
  const userId = sesion?.userId;
  const rol = sesion?.rol;

  useEffect(() => {
    if (bootstrapping || !userId || rol === 'cajero') {
      return;
    }

    let activo = true;
    leerCampusSeleccionado()
      .then((campus) => {
        if (activo) {
          setLecturaCampus({ userId, ruta, tieneCampus: campus !== null });
        }
      })
      .catch(() => {
        if (activo) {
          setLecturaCampus({ userId, ruta, tieneCampus: false });
        }
      });

    return () => {
      activo = false;
    };
  }, [bootstrapping, userId, rol, ruta]);

  // null = todavía no se resolvió la lectura para esta ruta y esta sesión.
  const tieneCampus =
    lecturaCampus !== null && lecturaCampus.userId === userId && lecturaCampus.ruta === ruta
      ? lecturaCampus.tieneCampus
      : null;

  // Al tocar una notificación push, navega a la pantalla resuelta desde el
  // payload (productoId → detalle; ordenId → seguimiento en vivo; si no hay
  // ids, data.url). Ver rutaDeNotificacion: solo rutas internas, nunca (auth).
  const abrirDesdePush = useCallback(
    (url: string) => {
      router.push(url as Href);
    },
    [router]
  );

  // Push (FCM, INT4-41/INT4-43): registra el dispositivo solo con sesión
  // activa y escucha notificaciones recibidas/abiertas. La bandeja local la
  // mantienen los listeners del hook (historialNotificaciones).
  const { estado: estadoPush, ultimaNotificacion } = useNotificacionesPush(
    sesion ? abrirDesdePush : undefined,
    Boolean(sesion)
  );

  // Stock en tiempo real (INT4-46): la cafetería a la que suscribirse depende
  // del rol (cajero → sesion.cafeteriaId; cliente → cafetería del campus
  // seleccionado). Cuando un producto pasa a agotado o vuelve a disponible,
  // la notificación entra a la bandeja y se muestra en el banner.
  const cafeteriaActual = useCafeteriaActual(
    sesion?.rol,
    sesion?.cafeteriaId ?? null,
    sesion?.userId
  );
  const { ultimaNotificacion: ultimaNotificacionStock } = useNotificacionesStock(
    cafeteriaActual,
    Boolean(sesion)
  );

  // El banner muestra la última notificación recibida de cualquiera de las dos
  // fuentes (push FCM o evento de stock): gana la que llegue más reciente.
  const [notificacionBanner, setNotificacionBanner] = useState<NotificacionRecibida | null>(null);
  useEffect(() => {
    if (ultimaNotificacion) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- el banner debe reflejar la última notificación de cada fuente en cuanto llega
      setNotificacionBanner(ultimaNotificacion);
    }
  }, [ultimaNotificacion]);
  useEffect(() => {
    if (ultimaNotificacionStock) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- el banner debe reflejar la última notificación de cada fuente en cuanto llega
      setNotificacionBanner(ultimaNotificacionStock);
    }
  }, [ultimaNotificacionStock]);

  // Depuración de FCM: mientras el push remoto no esté operativo (requiere
  // development build + google-services.json del proyecto Firebase), estos
  // logs muestran el motivo y la última notificación recibida.
  useEffect(() => {
    if (estadoPush.mensaje) {
      console.warn('[push]', estadoPush.mensaje);
    }
    if (ultimaNotificacion) {
      console.warn('[push] notificación recibida:', ultimaNotificacion);
    }
  }, [estadoPush, ultimaNotificacion]);

  useEffect(() => {
    if (bootstrapping) return;

    const inAuthGroup = segments[0] === '(auth)';

    if (!sesion && !inAuthGroup) {
      router.replace('/(auth)/portada');
      return;
    }
    if (!sesion) {
      return;
    }

    if (sesion.rol === 'cajero') {
      if (segments[0] !== '(cajero)') {
        router.replace('/(cajero)');
      }
      return;
    }

    // Mientras no se resolvió la lectura no se decide nada: mandar al catálogo
    // antes de leer la sede dejaría entrar a quien todavía no la eligió.
    if (tieneCampus === null) {
      return;
    }

    const enCampus = ruta === '(cliente)/campus';
    if (!tieneCampus && !enCampus) {
      router.replace('/(cliente)/campus');
      return;
    }
    if (tieneCampus && segments[0] !== '(cliente)') {
      router.replace('/(cliente)');
    }
  }, [sesion, bootstrapping, segments, ruta, router, tieneCampus]);

  // WebSocket de notificaciones: solo se conecta con sesión activa y lee el
  // JWT vigente en cada reconnect (el refresh puede rotar el accessToken).
  // Al cerrar sesión o desmontar el layout se corta y se limpian suscripciones.
  useEffect(() => {
    if (bootstrapping || !sesion) return;

    connectWebSocket(
      () => getAccessToken(),
      () => {
        /* console.warn('¡Listo! Conexión WebSocket establecida'); */
      }
    );

    return () => {
      disconnectWebSocket();
    };
  }, [sesion, bootstrapping]);

  if (bootstrapping) {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          paddingTop: insets.top,
        }}
      >
        <ActivityIndicator size="large" />
      </View>
    );
  }

  // INT4-96: un cajero cuya sesión no trae cafetería asignada no puede operar
  // ninguna pestaña del POS. En vez de dejar el mensaje de "no hay pedidos" o
  // un error de la API sin explicación en cada pantalla, se corta acá: se
  // muestra una sola pantalla con las acciones posibles (cerrar sesión o
  // avisar al administrador) y no se monta el grupo (cajero).
  if (cajeroSinCafeteria(sesion)) {
    return <SinCafeteriaAsignada />;
  }

  return (
    <View style={styles.contenedor}>
      <Slot />
      {/* Despliegue en primer plano (INT4-43): banner in-app con la última
          notificación recibida. Sin sesión no navega, solo informa. */}
      <BannerNotificacionPush
        notificacion={notificacionBanner}
        onAbrir={sesion ? abrirDesdePush : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  contenedor: { flex: 1 },
});

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        {/* El carrito va por dentro de AuthProvider porque se vacía solo al
            cerrar sesión: necesita ver quién tiene la sesión abierta. */}
        <CarritoProvider>
          <RootNavigator />
        </CarritoProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
