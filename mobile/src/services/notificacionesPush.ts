// src/services/notificacionesPush.ts
//
// Integración de Firebase Cloud Messaging (FCM) para notificaciones push
// (INT4-41) usando expo-notifications (SDK 57).
//
// En Android, expo-notifications usa FCM bajo el capó: getDevicePushTokenAsync()
// devuelve el token FCM nativo del dispositivo. En iOS devuelve el token APNs.
//
// Flujo de uso:
//   1. configurarManejadorNotificaciones()  → una vez, al arrancar la app,
//      para que las notificaciones se muestren con la app en primer plano.
//   2. registrarPush()  → pide permisos, crea el canal Android, obtiene el
//      token FCM, lo persiste en AsyncStorage y lo registra en el backend.
//   3. suscribirRoladoDeToken()  → reacciona si FCM/APNs rota el token en caliente:
//      da de baja el anterior y registra el nuevo (INT4-143).
//   4. eliminarRegistroPush()    → al cerrar sesión (INT4-42): borra el token
//      en el backend y limpia el almacenamiento local.
//
// El backend ya expone POST/DELETE /v1/notifications/device-token (INT2-114).
// El alta es idempotente: hace upsert por el hash del token, así que reentrar
// con la misma sesión o volver a iniciar sesión no crea registros duplicados.
// La baja repetida responde 204 sin revelar el propietario del token.
//
// NOTA: las notificaciones push remotas requieren un development build; en
// Expo Go (Android, SDK 53+) no están disponibles. Además, en Android el push
// usa el proyecto Firebase del archivo google-services.json; hasta que el
// equipo lo agregue, obtener el token puede fallar y se reporta sin romper.

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { getAccessToken, httpClient } from './httpClient';

// En Expo Go (Android, SDK 53+) importar expo-notifications lanza
// "Android Push notifications was removed from Expo Go" y tumbaría toda la app
// (este módulo se importa desde AuthContext). Se carga de forma diferida con
// require dentro de try/catch: donde no esté disponible, Notifications es null
// y las funciones de push actúan como no-op sin romper la app. El push remoto
// requiere un development build de todos modos.
type NotificationsDeExpo = typeof import('expo-notifications');
const Notifications: NotificationsDeExpo | null = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-notifications');
  } catch (error) {
    console.warn('[push] expo-notifications no disponible en este entorno:', error);
    return null;
  }
})();

// Canal Android donde se muestran las notificaciones de pedidos/retiros.
// Debe coincidir con defaultChannel del plugin en app.json.
export const CANAL_PEDIDOS = 'pedidos';

// Ruta canónica del device token. El gateway la rutea al notification-service
// con StripPrefix=1; centralizarla evita repetirla en cada llamada.
export const DEVICE_TOKEN_ENDPOINT = '/v1/notifications/device-token';

export interface EstadoPush {
  permiso: boolean;
  token: string | null;
  mensaje: string | null;
}

const TOKEN_STORAGE_KEY = '@app_fcm_token';

type PlataformaPush = 'android' | 'ios';
type TipoTokenPush = 'FCM' | 'APNS';

interface CuerpoDeviceToken {
  token: string;
  plataforma: PlataformaPush;
  tipoToken: TipoTokenPush;
}

// getDevicePushTokenAsync devuelve FCM en Android y APNs en iOS (SDK 57). En
// web no hay push remoto, así que no se arma ningún cuerpo ni se llama al API.
function cuerpoDeviceToken(token: string): CuerpoDeviceToken | null {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return null;
  }

  return {
    token,
    plataforma: Platform.OS,
    tipoToken: Platform.OS === 'ios' ? 'APNS' : 'FCM',
  };
}

// Define cómo se presentan las notificaciones cuando la app está en primer
// plano (imperativo llamarlo temprano; setNotificationHandler es global).
export function configurarManejadorNotificaciones(): void {
  if (!Notifications) {
    return;
  }
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });
}

// Android 8+ exige un canal por notificación; Android 13+ además pide crear
// al menos un canal ANTES de solicitar el token. Es un no-op en iOS.

export async function crearCanalPedidos(
  onAndroid: boolean = Platform.OS === 'android'
): Promise<void> {
  if (!onAndroid || !Notifications) {
    return;
  }

  await Notifications.setNotificationChannelAsync(CANAL_PEDIDOS, {
    name: 'Pedidos',
    description: 'Notificaciones de pedidos, pagos y retiros de CloudCoffee.',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
  });
}

// Pide el permiso de notificaciones si aún no está otorgado. En iOS hay que
// mirar ios.status (el campo granted raíz no cubre PROVISIONAL).
export async function solicitarPermisoNotificaciones(): Promise<boolean> {
  if (!Notifications) {
    return false;
  }
  const actual = await Notifications.getPermissionsAsync();
  if (permitido(actual)) {
    return true;
  }

  if (actual.status === 'undetermined') {
    const pedido = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    return permitido(pedido);
  }

  return false;
}

// Devuelve el token FCM (Android) o APNs (iOS) del dispositivo.
export async function obtenerTokenFCM(): Promise<string | null> {
  if (!Notifications) {
    return null;
  }
  const dispositivo = await Notifications.getDevicePushTokenAsync();
  return typeof dispositivo.data === 'string' ? dispositivo.data : null;
}

// Flujo completo de registro del dispositivo para push. Nunca lanza: devuelve
// un EstadoPush describiendo qué pasó (permiso, token y/o mensaje de error).
export async function registrarPush(
  onAndroid: boolean = Platform.OS === 'android'
): Promise<EstadoPush> {
  try {
    if (!onAndroid && Platform.OS === 'web') {
      return { permiso: false, token: null, mensaje: 'Push no disponible en web.' };
    }

    if (!Notifications) {
      return {
        permiso: false,
        token: null,
        mensaje: 'Push no disponible: requiere un development build (no funciona en Expo Go).',
      };
    }
    if (!getAccessToken()) {
      return { permiso: false, token: null, mensaje: 'Sin sesión activa: registro push omitido.' };
    }

    await crearCanalPedidos(onAndroid);

    const permiso = await solicitarPermisoNotificaciones();
    if (!permiso) {
      return { permiso: false, token: null, mensaje: 'Permiso de notificaciones denegado.' };
    }

    const token = await obtenerTokenFCM();
    if (!token) {
      return { permiso: true, token: null, mensaje: 'No se pudo obtener el token FCM.' };
    }

    await guardarToken(token);
    await registrarTokenEnBackend(token);

    return { permiso: true, token, mensaje: null };
  } catch (error) {
    const mensaje = error instanceof Error ? error.message : String(error);
    return { permiso: false, token: null, mensaje };
  }
}

// Registra el dispositivo en el backend vía el API Gateway.
// Contrato real (INT2-114): POST /v1/notifications/device-token con
//   Body: { "token": "...", "plataforma": "android" | "ios", "tipoToken": "FCM" | "APNS" }
// Responde 204. Repetir el alta es idempotente (upsert por hash del token), así
// que un segundo login o un reinicio con sesión guardada no duplica el registro.
let ultimoRegistrado: string | null = null;
let altaEnCurso: { token: string; promesa: Promise<void> } | null = null;

export async function registrarTokenEnBackend(token: string): Promise<void> {
  const cuerpo = cuerpoDeviceToken(token);
  if (!cuerpo) {
    console.warn('[push] El registro de device token solo aplica a Android/iOS.');
    return;
  }

  if (token === ultimoRegistrado) return;
  if (altaEnCurso?.token === token) return altaEnCurso.promesa;

  const promesa = (async () => {
    try {
      await httpClient.post(DEVICE_TOKEN_ENDPOINT, cuerpo);
      ultimoRegistrado = token;
    } catch (error) {
      console.warn('[push] No se pudo registrar el device token en el backend:', error);
    } finally {
      altaEnCurso = null;
    }
  })();

  altaEnCurso = { token, promesa };
  return promesa;
}

// Elimina el registro del dispositivo en el backend vía el API Gateway.
// Contrato real (INT2-114): DELETE /v1/notifications/device-token con el mismo
// body. Responde 204 también si el token ya no existía o era de otro usuario.
export async function eliminarTokenEnBackend(token: string): Promise<void> {
  const cuerpo = cuerpoDeviceToken(token);
  if (!cuerpo) {
    console.warn('[push] La baja de device token solo aplica a Android/iOS.');
    return;
  }

  try {
    await httpClient.delete(DEVICE_TOKEN_ENDPOINT, { data: cuerpo });
  } catch (error) {
    // El cierre de sesión no puede quedar atrapado por una falla de red: la
    // limpieza local se hace igual en eliminarRegistroPush().
    console.warn('[push] No se pudo eliminar el device token en el backend:', error);
  }
}

// Elimina el registro push completo del dispositivo (INT4-42): borra el token
// en el backend (si hay uno guardado) y lo limpia del almacenamiento local.
// Debe ejecutarse ANTES de limpiar los tokens de auth para que el DELETE
// viaje con el Bearer vigente. Nunca lanza.
export async function eliminarRegistroPush(): Promise<void> {
  const token = await obtenerTokenGuardado();
  if (token) {
    await eliminarTokenEnBackend(token);
  }
  await limpiarTokenGuardado();
  ultimoRegistrado = null;
}

// Persiste el token localmente para re-registrarlo sin depender de la sesión.
export async function guardarToken(token: string): Promise<void> {
  await AsyncStorage.setItem(TOKEN_STORAGE_KEY, token);
}

export async function obtenerTokenGuardado(): Promise<string | null> {
  return AsyncStorage.getItem(TOKEN_STORAGE_KEY);
}

export async function limpiarTokenGuardado(): Promise<void> {
  await AsyncStorage.removeItem(TOKEN_STORAGE_KEY);
}

// Se suscribe a la rotación del token por parte de FCM/APNs. Devuelve una
// función de limpieza para el cleanup del useEffect.
//
// El backend no considera "la misma persona" a dos tokens distintos: al rotar
// hay que dar de baja el anterior y registrar el nuevo. Si no, quedarían dos
// filas apuntando al mismo dispositivo y llegarían notificaciones duplicadas.
export function suscribirRoladoDeToken(alNuevoToken: (token: string) => void): () => void {
  if (!Notifications) {
    return () => {};
  }
  const suscripcion = Notifications.addPushTokenListener((dispositivo) => {
    if (typeof dispositivo.data !== 'string') {
      return;
    }

    const token = dispositivo.data;
    void (async () => {
      try {
        const anterior = await obtenerTokenGuardado();
        if (anterior && anterior !== token) {
          await eliminarTokenEnBackend(anterior);
        }
        await guardarToken(token);
        await registrarTokenEnBackend(token);
      } catch (error) {
        console.warn('[push] No se pudo sincronizar el device token rotado:', error);
      } finally {
        alNuevoToken(token);
      }
    })();
  });

  return () => suscripcion.remove();
}

// Resuelve la pantalla interna que debe abrirse al tocar una notificación
// (INT4-141). Prioriza los ids del payload sobre data.url para no depender de
// que el emisor mande una URL correcta:
//   - productoId → detalle del producto (p. ej. aviso de reposición).
//   - ordenId    → seguimiento en vivo de esa orden.
// Si no hay ids, se usa data.url como respaldo (compra/pago sin orden puntual).
// Los ids se codifican para que un valor manipulado no pueda cambiar de ruta.
export function rutaDeNotificacion(data: Record<string, unknown> | undefined): string | null {
  const productoId = idDePayload(data?.productoId);
  if (productoId) {
    return `/(cliente)/producto/${encodeURIComponent(productoId)}`;
  }

  const ordenId = idDePayload(data?.ordenId);
  if (ordenId) {
    return `/(cliente)/seguimientos?ordenId=${encodeURIComponent(ordenId)}`;
  }

  return urlDeNotificacion(data);
}

// Extrae la URL interna navegable desde data.url de una notificación push.
// Devuelve null cuando el valor no es una ruta interna segura (evita abrir
// enlaces externos o flujos de auth desde la bandeja de notificaciones).
export function urlDeNotificacion(data: Record<string, unknown> | undefined): string | null {
  const url = data?.url;
  if (typeof url !== 'string' || !url.startsWith('/')) {
    return null;
  }
  if (url.startsWith('//')) {
    return null;
  }
  if (url.startsWith('/(auth)')) {
    return null;
  }
  return url;
}

// Devuelve el id de texto no vacío del payload, o null si falta o no es texto.
function idDePayload(valor: unknown): string | null {
  if (typeof valor !== 'string') {
    return null;
  }
  const id = valor.trim();
  return id.length > 0 ? id : null;
}

interface PermisoNotificacionesComparable {
  granted: boolean;
  ios?: { status?: number } | null;
}

function permitido(estado: PermisoNotificacionesComparable): boolean {
  return (
    estado.granted || estado.ios?.status === Notifications?.IosAuthorizationStatus?.PROVISIONAL
  );
}
