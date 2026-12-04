// src/app/(cliente)/resultado-pago.tsx
//
// Puente entre Checkout Pro y el recorrido de retiro.
// NO confía en params de retorno: consulta PRIMERO
// GET /v1/compras/{compraId}/pago y después GET /v1/compras/{compraId}.
// Decide con el estado real del backend:
//   - aprobado/pendiente con 1 orden activa → /(cliente)/seguimientos (orden en vivo).
//   - aprobado/pendiente con varias órdenes  → /(cliente)/mis-compras (compra multi-cafetería).
//   - rechazado → esta misma vista ofrece volver al carrito, que NO se vació.
//   - sin pago / error → vista de "no pudimos confirmar" con reintento.
//
// Reabrir o recargar la pantalla vuelve a consultar: el estado nunca queda
// cacheado en la app.

import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { AxiosError } from 'axios';

import { ErrorBackend } from '../../components/ErrorBackend';
import { Presionable } from '../../components/Presionable';
import { useCarrito } from '../../context/CarritoContext';
import { obtenerCompra } from '../../services/compras';
import { ApiProblem, toApiError } from '../../services/httpClient';
import { consultarPago } from '../../services/pagos';
import type { Compra, EstadoPago } from '../../types/domain';

type Resultado = 'aprobado' | 'rechazado' | 'pendiente' | 'desconocido';

interface ContenidoResultado {
  titulo: string;
  mensaje: string;
  color: string;
  emoji: string;
}

const CONTENIDO_POR_ESTADO: Record<Resultado, ContenidoResultado> = {
  aprobado: {
    titulo: 'Pago aprobado',
    mensaje: 'Order confirmó tu pago. Estamos preparando tu código QR de retiro.',
    color: '#00A650',
    emoji: '✅',
  },
  rechazado: {
    titulo: 'Pago rechazado',
    mensaje:
      'Order rechazó el pago. Tu carrito sigue igual: podés volver a intentar sin perder tus productos.',
    color: '#D32F2F',
    emoji: '❌',
  },
  pendiente: {
    titulo: 'Pago pendiente',
    mensaje:
      'Tu pago sigue en proceso. Te llevamos al seguimiento de tu orden para ver el estado en vivo.',
    color: '#F5A623',
    emoji: '⏳',
  },
  desconocido: {
    titulo: 'No pudimos confirmar el estado',
    mensaje:
      'No pudimos leer el estado real de tu compra. Revisá "Mis compras" o intentá de nuevo.',
    color: '#757575',
    emoji: '⚠️',
  },
};

function textoUnico(valor: string | string[] | undefined): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}

// Un pago en conciliación tampoco es un aprobado: se sigue en la orden en vivo,
// igual que uno pendiente. Normalizar acá evita que la navegación compare estados
// crudos y olvide uno de los valores reales del CHECK de `pagos.estado`.
function resultadoDeEstadoPago(estado: EstadoPago): Resultado {
  if (estado === 'aprobado') return 'aprobado';
  if (estado === 'rechazado' || estado === 'cancelado' || estado === 'vencido') return 'rechazado';
  return 'pendiente';
}

// Deriva el resultado del pago de la compra real. `pago` es la fuente de verdad;
// si la compra es antigua y no trae pago, el estado de la compra da una señal
// conservadora (nunca afirmamos un aprobado que el backend no dijo).
function resultadoDeCompra(compra: Compra | null): Resultado {
  if (!compra) return 'desconocido';

  const pago = compra.pago ?? null;
  if (pago) return resultadoDeEstadoPago(pago.estado);

  if (compra.estado === 'pagado') return 'aprobado';
  if (compra.estado === 'cancelado') return 'rechazado';
  return 'pendiente';
}

export default function ResultadoPagoScreen() {
  const params = useLocalSearchParams<{
    compraId?: string;
    pagoId?: string;
    paymentId?: string;
  }>();

  const compraId = textoUnico(params.compraId) ?? '';
  const pagoId = textoUnico(params.pagoId) ?? textoUnico(params.paymentId) ?? '';

  const [compra, setCompra] = useState<Compra | null>(null);
  const [cargando, setCargando] = useState(true);
  // Se guarda el error original: la tarjeta compartida lo normaliza con
  // toApiError, para que un cambio de formato se arregle en un solo lugar.
  const [error, setError] = useState<unknown>(null);
  const { vaciar } = useCarrito();

  const recargar = useCallback(async (): Promise<void> => {
    if (!compraId) {
      setCompra(null);
      setError('No hay una compra asociada a este pago.');
      setCargando(false);
      return;
    }

    setCargando(true);
    setError(null);
    try {
      // INT4-130: el pago existente se consulta PRIMERO. Su estado manda por
      // encima del pago embebido en la compra; la compra se lee después para
      // saber a qué orden/seguimiento navegar.
      let estadoDelPago: EstadoPago | null = null;
      try {
        const pago = await consultarPago(compraId);
        estadoDelPago = pago.estado;
      } catch (thrown) {
        const apiError = toApiError(thrown as AxiosError<ApiProblem>);
        if (apiError.status === 404) {
          // Compra antigua sin pago: la compra puede dar una señal válida.
          console.warn('[ResultadoPago] La compra todavía no tiene pago:', apiError.message);
        } else {
          // INT4-132: un fallo real de /pago NO habilita la navegación. Sube al
          // catch exterior para mostrar el mismo error y permitir reintentar.
          throw thrown;
        }
      }

      const actual = await obtenerCompra(compraId);
      setCompra(actual);

      // Navegación por estado REAL, no por el params con el que se abrió la
      // pantalla. replace para que volver atrás no reabra el checkout.
      // Si la compra tiene más de una orden activa (multi-cafetería), se va a
      // Mis Compras para no forzar el seguimiento de una sola orden.
      const resultado = estadoDelPago
        ? resultadoDeEstadoPago(estadoDelPago)
        : resultadoDeCompra(actual);
      // Pendiente también vacía: la compra ya fue creada y el carrito no debe
      // quedar armado mientras el pago se confirma. Rechazado/cancelado/vencido
      // conservan el carrito para reintentar.
      if (resultado === 'aprobado' || resultado === 'pendiente') {
        vaciar();
        const activas = actual.ordenes.filter((orden) => orden.estado !== 'cancelado');
        if (activas.length === 1) {
          router.replace({
            pathname: '/(cliente)/seguimientos',
            params: { compraId, ordenId: activas[0].ordenId },
          });
        } else {
          router.replace('/(cliente)/mis-compras');
        }
      }
    } catch (thrown) {
      const apiError = toApiError(thrown as AxiosError<ApiProblem>);
      console.error('[ResultadoPago] No se pudo consultar el estado:', apiError.message);
      setCompra(null);
      setError(thrown);
    } finally {
      setCargando(false);
    }
  }, [compraId, vaciar]);

  useFocusEffect(
    useCallback(() => {
      void recargar();
    }, [recargar])
  );

  const estado = resultadoDeCompra(compra);
  const contenido = CONTENIDO_POR_ESTADO[estado];

  if (cargando) {
    return (
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <Presionable
          style={styles.botonVolver}
          onPress={() => router.back()}
          testID="resultado-volver"
        >
          <Text style={styles.botonVolverTexto}>← Volver</Text>
        </Presionable>
        <ActivityIndicator size="large" color="#0052CC" testID="resultado-cargando" />
        <Text style={styles.mensaje}>Consultando el estado real de tu pago…</Text>
      </SafeAreaView>
    );
  }

  if (error !== null) {
    return (
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <ScrollView contentContainerStyle={styles.contenido} showsVerticalScrollIndicator={false}>
          <Presionable
            style={styles.botonVolver}
            onPress={() => router.back()}
            testID="resultado-volver"
          >
            <Text style={styles.botonVolverTexto}>← Volver</Text>
          </Presionable>
          <ErrorBackend
            error={error}
            mensaje={typeof error === 'string' ? error : undefined}
            onReintentar={() => void recargar()}
            testID="resultado-error"
            tituloTestID="resultado-titulo"
            mensajeTestID="resultado-mensaje"
            reintentarTestID="resultado-reintentar"
          />
          <View style={styles.acciones}>
            <Presionable
              style={[styles.boton, styles.botonSecundario]}
              onPress={() => router.replace('/mis-compras')}
              testID="resultado-ir-compras"
            >
              <Text style={styles.botonSecundarioTexto}>Ver mis compras</Text>
            </Presionable>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.contenido} showsVerticalScrollIndicator={false}>
        {/* INT4-145: sin Tabs, toda pantalla que tiene una anterior ofrece su
            volver explícito. Acá el stack previo es el carrito (checkout usó
            replace para no quedar en el historial). */}
        <Presionable
          style={styles.botonVolver}
          onPress={() => router.back()}
          testID="resultado-volver"
        >
          <Text style={styles.botonVolverTexto}>← Volver</Text>
        </Presionable>
        <Text style={styles.emoji}>{contenido.emoji}</Text>
        <Text style={[styles.titulo, { color: contenido.color }]} testID="resultado-titulo">
          {contenido.titulo}
        </Text>
        <Text style={styles.mensaje} testID="resultado-mensaje">
          {contenido.mensaje}
        </Text>

        {!!compra && (
          <Text style={styles.detalle} testID="resultado-compra">
            Compra: {compra.compraId}
          </Text>
        )}
        {!!pagoId && (
          <Text style={styles.detalle} testID="resultado-pago">
            Pago: {pagoId}
          </Text>
        )}

        <View style={styles.acciones}>
          {estado === 'rechazado' && (
            <Presionable
              style={[styles.boton, { backgroundColor: contenido.color }]}
              onPress={() => router.replace('/carrito')}
              testID="resultado-ir-carrito"
            >
              <Text style={styles.botonTexto}>Volver al carrito</Text>
            </Presionable>
          )}

          {estado === 'pendiente' && (
            <Presionable
              style={[styles.boton, { backgroundColor: contenido.color }]}
              onPress={() => {
                const activas = (compra?.ordenes ?? []).filter((o) => o.estado !== 'cancelado');
                if (activas.length === 1) {
                  router.replace({
                    pathname: '/(cliente)/seguimientos',
                    params: { compraId, ordenId: activas[0].ordenId },
                  });
                } else {
                  router.replace('/(cliente)/mis-compras');
                }
              }}
              testID="resultado-ir-seguimiento"
            >
              <Text style={styles.botonTexto}>
                {(compra?.ordenes ?? []).filter((o) => o.estado !== 'cancelado').length === 1
                  ? 'Seguir mi pedido'
                  : 'Ver mis compras'}
              </Text>
            </Presionable>
          )}

          {estado === 'desconocido' && (
            <Presionable
              style={[styles.boton, { backgroundColor: contenido.color }]}
              onPress={() => void recargar()}
              testID="resultado-reintentar"
            >
              <Text style={styles.botonTexto}>Reintentar consulta</Text>
            </Presionable>
          )}

          <Presionable
            style={[styles.boton, styles.botonSecundario]}
            onPress={() => router.replace('/mis-compras')}
            testID="resultado-ir-compras"
          >
            <Text style={[styles.botonTexto, styles.botonSecundarioTexto]}>Ver mis compras</Text>
          </Presionable>

          <Presionable
            style={[styles.boton, styles.botonSecundario]}
            onPress={() => router.replace('/')}
            testID="resultado-ir-catalogo"
          >
            <Text style={[styles.botonTexto, styles.botonSecundarioTexto]}>Volver al catálogo</Text>
          </Presionable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  contenido: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emoji: {
    fontSize: 64,
    marginBottom: 16,
  },
  titulo: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 12,
    textAlign: 'center',
  },
  mensaje: {
    fontSize: 15,
    color: '#444',
    textAlign: 'center',
    marginBottom: 16,
    lineHeight: 22,
  },
  detalle: {
    fontSize: 12,
    color: '#999',
    marginTop: 2,
  },
  botonVolver: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
    marginBottom: 12,
  },
  botonVolverTexto: {
    color: '#0052CC',
    fontSize: 14,
    fontWeight: '600',
  },
  acciones: {
    width: '100%',
    marginTop: 32,
    gap: 12,
  },
  boton: {
    paddingVertical: 14,
    borderRadius: 8,
    alignItems: 'center',
  },
  botonSecundario: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: '#ccc',
  },
  botonTexto: {
    color: 'white',
    fontSize: 16,
    fontWeight: '600',
  },
  botonSecundarioTexto: {
    color: '#333',
  },
});
