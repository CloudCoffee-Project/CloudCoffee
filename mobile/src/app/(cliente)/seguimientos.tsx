// src/app/(cliente)/seguimientos.tsx
//
// Seguimiento en vivo de una orden (INT4-6, adaptado a INT4-128). El estado BASE
// se consulta por HTTP al enfocar (GET /v1/orders/{ordenId}, resolviendo la
// orden desde compraId cuando hace falta) y los CAMBIOS llegan por WebSocket
// vía useOrdenEstado. Así, recargar o reabrir siempre muestra el estado real y
// no depende de un parámetro que pueda quedar viejo.
//
// Para verse igual que Mis Compras, la pantalla muestra el FOLIO de la orden
// (no el id de la compra), «Campus · Cafetería» en "Retiras en" y la misma
// etiqueta de estado ("Esperando confirmación de retiro" cuando está pagada).
// El folio y la cafetería se completan con el snapshot de la compra si el GET
// de la orden no los trae.
//
// El botón de QR aparece SOLO en 'listo_para_retiro', el único estado en que
// Order habilita GET /v1/orders/{ordenId}/qr. La pantalla de QR vuelve a pedirlo
// al backend: acá no se arma ni se guarda ningún código.

import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Presionable } from '../../components/Presionable';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AxiosError } from 'axios';

import { useOrdenEstado } from '../../hooks/useOrdenEstado';
import { listarCampus } from '../../services/catalog';
import { obtenerCompra } from '../../services/compras';
import { ApiProblem, toApiError } from '../../services/httpClient';
import { obtenerOrden } from '../../services/ordenes';
import { esEstadoOrden } from '../../types/domain';
import { visualEstadoOrdenCliente } from '../../utils/estadosOrden';
import type { Campus, EstadoOrden, Orden } from '../../types/domain';

const PASOS_SEGUIMIENTO = [
  {
    titulo: 'Orden recibida',
    descripcion: 'Tu pedido fue confirmado y está en proceso.',
  },
  {
    titulo: 'Preparando tu pedido',
    descripcion: 'Los baristas están preparando tu café en la cafetería.',
  },
  {
    titulo: 'Listo para retiro',
    descripcion: 'Tu pedido te espera en la barra de la cafetería.',
  },
] as const;

// Order solo habilita el QR cuando la orden alcanzó este estado.
const ESTADO_CON_QR: EstadoOrden = 'listo_para_retiro';

// Estados en los que todavía tiene sentido avisar que el QR se habilita más
// adelante. En los terminales (entregado o no retirado) el aviso sobra: la
// instrucción de la tarjeta ya explica que el pedido se cerró.
const ESTADOS_ESPERANDO_QR: readonly EstadoOrden[] = [
  'revision_requerida',
  'pendiente_pago',
  'pagado',
];

// Devuelve el índice (0-based) del hito actual del timeline según el estado
// real de la orden. `pasos.length` significa "todos completados" (entregado)
// y -1 el estado terminal cancelado.
function pasoDelEstado(estado: EstadoOrden): number {
  switch (estado) {
    case 'revision_requerida':
    case 'pendiente_pago':
      return 0;
    case 'pagado':
      return 1;
    case 'listo_para_retiro':
    case 'no_retirado_pendiente_revision':
    case 'no_retirado_final':
      return 2;
    case 'entregado':
      return PASOS_SEGUIMIENTO.length;
    case 'cancelado':
      return -1;
  }
}

function textoUnico(valor: string | string[] | undefined): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}

function elegirOrden(ordenes: Orden[]): Orden | undefined {
  return (
    ordenes.find((orden) => orden.estado !== 'cancelado') ??
    (ordenes.length > 0 ? ordenes[ordenes.length - 1] : undefined)
  );
}

// Igual que en Mis Compras: "pagado" se expresa como espera de retiro; el resto
// usa la etiqueta canónica del estado.
function etiquetaEstadoOrdenCliente(estado: EstadoOrden): string {
  if (estado === 'pagado') {
    return '🔵 Esperando confirmación de retiro';
  }
  return visualEstadoOrdenCliente(estado).etiqueta;
}

// El backend de compras devuelve la cafetería de cada orden pero no su campus.
// GET /v1/catalog/campus trae las cafeterías de cada sede, así que se arma un
// índice cafeteriaId → nombre de campus (mismo criterio que Mis Compras).
function indiceCampusPorCafeteria(campus: Campus[]): Record<string, string> {
  const indice: Record<string, string> = {};
  for (const sede of campus) {
    for (const cafeteria of sede.cafeterias ?? []) {
      indice[cafeteria.id] = sede.nombre;
    }
  }
  return indice;
}

function formatoMonto(monto: number): string {
  return `$${monto.toLocaleString('es-CL')}`;
}

function formatoFechaHora(iso?: string | null): string | null {
  if (!iso) return null;
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return null;
  const dos = (n: number): string => String(n).padStart(2, '0');
  return `${dos(fecha.getDate())}/${dos(fecha.getMonth() + 1)}/${fecha.getFullYear()} · ${dos(
    fecha.getHours()
  )}:${dos(fecha.getMinutes())}`;
}

// Una frase corta que dice qué hacer (o qué está pasando) según el estado real.
// No reemplaza el timeline: lo aterriza en una instrucción concreta, incluida la
// cafetería de retiro cuando el contrato la trae.
function instruccionDelEstado(estado: EstadoOrden | null, cafeteria: string | null): string {
  const lugar = cafeteria ? ` en ${cafeteria}` : '';

  switch (estado) {
    case 'revision_requerida':
      return 'Estamos revisando la disponibilidad de tu pedido. Te avisaremos cuando continúe.';
    case 'pendiente_pago':
      return 'Tu pago está en proceso. Apenas se confirme, la cafetería recibirá el pedido.';
    case 'pagado':
      return cafeteria
        ? `${cafeteria} está preparando tu pedido. Te avisaremos cuando esté listo.`
        : 'La cafetería está preparando tu pedido. Te avisaremos cuando esté listo.';
    case 'listo_para_retiro':
      return `Tu pedido te espera${lugar}. Abre tu código de retiro y muéstralo en la barra.`;
    case 'no_retirado_pendiente_revision':
    case 'no_retirado_final':
      return 'El pedido no fue retirado y quedó cerrado. Puedes revisar aquí el detalle de lo que compraste.';
    case 'entregado':
      return 'Pedido entregado. ¡Que lo disfrutes!';
    case 'cancelado':
      return 'Este pedido fue cancelado. Aquí puedes revisar el detalle de la compra.';
    default:
      return 'El estado se actualiza en tiempo real mientras la cafetería prepara tu pedido.';
  }
}

export default function SeguimientosScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const params = useLocalSearchParams();
  const compraId = textoUnico(params.compraId) ?? '';
  const ordenParam = textoUnico(params.ordenId) ?? textoUnico(params.id) ?? '';
  const estadoParam = textoUnico(params.estado);

  const [orden, setOrden] = useState<Orden | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // cafeteriaId → nombre del campus. Dato de apoyo: si el catálogo falla, se
  // muestra solo la cafetería.
  const [campusPorCafeteria, setCampusPorCafeteria] = useState<Record<string, string>>({});

  const recargar = useCallback(async (): Promise<void> => {
    if (!ordenParam && !compraId) {
      setOrden(null);
      setError('No hay una orden asociada a esta compra.');
      setCargando(false);
      return;
    }

    setCargando(true);
    setError(null);
    try {
      // Snapshot de la compra: trae folio y cafetería aunque el GET de la orden
      // no los incluya. Si ya conocemos la orden, es de mejor esfuerzo.
      let snapshot: Orden | undefined;
      if (compraId) {
        try {
          const compra = await obtenerCompra(compraId);
          snapshot = ordenParam
            ? compra.ordenes.find((o) => o.ordenId === ordenParam)
            : elegirOrden(compra.ordenes);
        } catch (thrown) {
          if (!ordenParam) {
            throw thrown;
          }
        }
      }

      const idOrden = ordenParam || snapshot?.ordenId;
      if (!idOrden) {
        setOrden(null);
        setError('No hay una orden asociada a esta compra.');
        return;
      }

      // GET /orders/{id} da el estado actual; el snapshot completa lo que falte.
      const actual = await obtenerOrden(idOrden);
      setOrden({
        ...snapshot,
        ...actual,
        codigoOrden: actual.codigoOrden || snapshot?.codigoOrden,
        cafeteriaId: actual.cafeteriaId || snapshot?.cafeteriaId,
        cafeteriaNombre: actual.cafeteriaNombre || snapshot?.cafeteriaNombre,
      } as Orden);
    } catch (thrown) {
      const apiError = toApiError(thrown as AxiosError<ApiProblem>);
      console.error('[Seguimientos] No se pudo cargar la orden:', apiError.message);
      setOrden(null);
      setError(apiError.message);
    } finally {
      setCargando(false);
    }
  }, [compraId, ordenParam]);

  const cargarCampus = useCallback(async (): Promise<void> => {
    try {
      setCampusPorCafeteria(indiceCampusPorCafeteria(await listarCampus()));
    } catch {
      // Sin campus la pantalla sigue siendo útil: se muestra solo la cafetería.
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void recargar();
      void cargarCampus();
    }, [recargar, cargarCampus])
  );

  // Suscripción en vivo: se conecta apenas conocemos el id (param o respuesta
  // del GET) y el último evento gana sobre el estado base de HTTP.
  const estadoEnVivo = useOrdenEstado(orden?.ordenId ?? ordenParam);
  const estadoBase: EstadoOrden | null = orden
    ? orden.estado
    : esEstadoOrden(estadoParam)
      ? estadoParam
      : null;
  const estado: EstadoOrden | null = esEstadoOrden(estadoEnVivo) ? estadoEnVivo : estadoBase;

  const pasoActual = estado === null ? null : pasoDelEstado(estado);
  const puedeVerQr = estado === ESTADO_CON_QR;
  const pill =
    estado === null ? { fondo: '#F3F4F6', texto: '#6B7280' } : visualEstadoOrdenCliente(estado);
  const etiqueta = estado === null ? 'Esperando estado…' : etiquetaEstadoOrdenCliente(estado);
  const ordenId = orden?.ordenId ?? ordenParam;
  const cafeteriaNombre = orden?.cafeteriaNombre ?? null;
  const campusNombre = orden?.cafeteriaId ? campusPorCafeteria[orden.cafeteriaId] : undefined;
  const lugarRetiro = cafeteriaNombre
    ? campusNombre
      ? `${campusNombre} · ${cafeteriaNombre}`
      : cafeteriaNombre
    : null;
  const instruccion = instruccionDelEstado(estado, cafeteriaNombre);
  const fechaOrden = formatoFechaHora(orden?.creadoAt);

  const abrirQrRetiro = (): void => {
    if (!ordenId) return;
    router.push({
      pathname: '/(cliente)/qr-retiro',
      params: {
        ...(compraId ? { compraId } : {}),
        ordenId,
      },
    });
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 16 }]}>
      <View style={styles.header}>
        <Presionable
          onPress={() => router.replace('/(cliente)/mis-compras')}
          hitSlop={12}
          style={styles.backButton}
        >
          <Text style={styles.backText}>← Volver</Text>
        </Presionable>
        <Text style={styles.headerTitle}>Seguimiento</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {cargando ? (
          <View style={styles.emptyCard} testID="seguimiento-cargando">
            <ActivityIndicator size="large" color="#0052CC" />
            <Text style={styles.emptyText}>Consultando el estado de tu orden…</Text>
          </View>
        ) : error || !ordenId ? (
          <View style={styles.emptyCard} testID="seguimiento-error">
            <Text style={styles.emptyIcon}>☕</Text>
            <Text style={styles.emptyTitle}>No pudimos cargar tu orden</Text>
            <Text style={styles.emptyText}>
              {error ?? 'Cuando realices una compra en el carrito, aquí verás su seguimiento.'}
            </Text>
            <Presionable style={styles.primaryButton} onPress={() => void recargar()}>
              <Text style={styles.primaryButtonText}>Reintentar</Text>
            </Presionable>
          </View>
        ) : (
          <>
            <View style={styles.badge}>
              <Text style={styles.badgeText}>SEGUIMIENTO DE RETIRO</Text>
            </View>
            <Text style={styles.subtitle}>El estado de tu pedido se actualiza en tiempo real.</Text>

            <View style={styles.ticketCard}>
              <Text style={styles.orderLabel}>FOLIO</Text>
              <Text style={styles.orderId} numberOfLines={1} testID="seguimiento-orden">
                #{orden?.codigoOrden || ordenId}
              </Text>

              {fechaOrden ? (
                <Text style={styles.orderFecha} testID="seguimiento-fecha">
                  {fechaOrden}
                </Text>
              ) : null}

              {lugarRetiro ? (
                <>
                  <View style={styles.divider} />
                  <View style={styles.retiro} testID="seguimiento-cafeteria">
                    <Text style={styles.retiroIcono}>📍</Text>
                    <View style={styles.retiroInfo}>
                      <Text style={styles.retiroLabel}>RETIRAS EN</Text>
                      <Text style={styles.retiroNombre} numberOfLines={2}>
                        {lugarRetiro}
                      </Text>
                    </View>
                  </View>
                </>
              ) : null}

              <View style={styles.divider} />
              <Text style={styles.statusLabel}>ESTADO DE TU PEDIDO</Text>
              <View style={[styles.statusPill, { backgroundColor: pill.fondo }]}>
                <Text
                  style={[styles.statusPillText, { color: pill.texto }]}
                  testID="seguimiento-estado"
                >
                  {etiqueta}
                </Text>
              </View>
            </View>

            {orden?.items?.length ? (
              <View style={styles.detalleCard} testID="seguimiento-detalle">
                <Text style={styles.detalleTitulo}>Detalle de tu compra</Text>
                {orden.items.map((item) => (
                  <View key={item.ordenItemId} style={styles.detalleFila}>
                    <View style={styles.detalleItemInfo}>
                      <Text style={styles.detalleItemNombre} numberOfLines={2}>
                        {item.productoNombre}
                      </Text>
                      <Text style={styles.detalleItemCantidad}>x{item.cantidad}</Text>
                    </View>
                    <Text style={styles.detalleItemPrecio}>
                      {formatoMonto(item.cantidad * item.precioUnitario)}
                    </Text>
                  </View>
                ))}
                <View style={styles.detalleDivider} />
                <View style={styles.detalleTotalFila}>
                  <Text style={styles.detalleTotalLabel}>Total</Text>
                  <Text style={styles.detalleTotalMonto} testID="seguimiento-total">
                    {formatoMonto(orden.montoTotal)}
                  </Text>
                </View>
              </View>
            ) : null}

            {estado === ESTADO_CON_QR ? (
              <View
                style={styles.listoBanner}
                testID="seguimiento-listo-banner"
                accessibilityLiveRegion="polite"
              >
                <View style={styles.listoBannerIconoWrap}>
                  <Text style={styles.listoBannerIcono}>✓</Text>
                </View>
                <View style={styles.listoBannerTextoWrap}>
                  <Text style={styles.listoBannerTitulo}>¡Tu pedido está listo!</Text>
                  <Text style={styles.listoBannerTexto}>
                    Muestra tu código de retiro en la barra
                    {cafeteriaNombre ? ` de ${cafeteriaNombre}` : ''}. Te avisamos en tiempo real,
                    sin necesidad de recargar.
                  </Text>
                </View>
              </View>
            ) : null}

            <View style={styles.instruccionCard} testID="seguimiento-instruccion">
              <Text style={styles.instruccionIcono}>💡</Text>
              <Text style={styles.instruccionTexto}>{instruccion}</Text>
            </View>

            {estado === 'cancelado' && (
              <View style={styles.cancelBanner}>
                <Text style={styles.cancelBannerText}>Tu pedido fue cancelado.</Text>
              </View>
            )}

            <View style={styles.timelineContainer} testID="seguimiento-timeline">
              {PASOS_SEGUIMIENTO.map((paso, index) => {
                const completado = pasoActual !== null && index < pasoActual;
                const activo = pasoActual === index;
                const lineaCompletada = pasoActual !== null && pasoActual > index;

                return (
                  <View key={paso.titulo} style={styles.timelineItem}>
                    <View style={styles.indicatorContainer}>
                      <View
                        style={[
                          styles.circle,
                          completado && styles.circleCompleted,
                          activo && styles.circleActive,
                          !completado && !activo && styles.circlePending,
                        ]}
                      >
                        {activo && <View style={styles.innerDot} />}
                      </View>
                      {index < PASOS_SEGUIMIENTO.length - 1 && (
                        <View
                          style={[
                            styles.line,
                            lineaCompletada ? styles.lineCompleted : styles.linePending,
                          ]}
                        />
                      )}
                    </View>

                    <View style={styles.timelineContent}>
                      <Text
                        style={[styles.stepTitle, (activo || completado) && styles.stepTitleActive]}
                      >
                        {paso.titulo}
                      </Text>
                      <Text style={styles.stepDescription}>{paso.descripcion}</Text>
                    </View>
                  </View>
                );
              })}
            </View>

            {puedeVerQr ? (
              <Presionable
                style={styles.primaryButton}
                onPress={abrirQrRetiro}
                testID="seguimiento-ver-qr"
              >
                <Text style={styles.primaryButtonText}>Ver código de retiro</Text>
              </Presionable>
            ) : estado === null || ESTADOS_ESPERANDO_QR.includes(estado) ? (
              <View style={styles.qrPendiente} testID="seguimiento-sin-qr">
                <Text style={styles.qrPendienteTexto}>
                  El código de retiro se habilita cuando tu orden esté lista para retiro.
                </Text>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#FAF7F2',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#EFE9DE',
  },
  backButton: {
    width: 60,
  },
  backText: {
    color: '#6B7280',
    fontSize: 14,
    fontWeight: '700',
  },
  headerTitle: {
    color: '#1D2433',
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  headerSpacer: {
    width: 60,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 48,
  },
  badge: {
    alignSelf: 'flex-start',
    backgroundColor: '#FFF8DF',
    borderWidth: 1,
    borderColor: '#F3DC87',
    borderRadius: 14,
    paddingHorizontal: 9,
    paddingVertical: 4,
    marginBottom: 10,
  },
  badgeText: {
    color: '#B28300',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  subtitle: {
    color: '#6B7280',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 20,
  },
  ticketCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#EFE9DE',
    borderRadius: 20,
    padding: 20,
    alignItems: 'center',
    marginBottom: 8,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 3,
  },
  orderLabel: {
    color: '#6B7280',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 4,
  },
  orderId: {
    color: '#1D2433',
    fontSize: 14, // antes 18
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  orderFecha: {
    color: '#6B7280',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
  },
  divider: {
    width: '100%',
    height: 1,
    backgroundColor: '#EFE9DE',
    marginVertical: 14,
  },
  retiro: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  retiroIcono: {
    fontSize: 18,
  },
  retiroInfo: {
    flexShrink: 1,
  },
  retiroLabel: {
    color: '#6B7280',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 2,
  },
  retiroNombre: {
    color: '#1D2433',
    fontSize: 15,
    fontWeight: '800',
  },
  statusLabel: {
    color: '#6B7280',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 6,
  },
  statusPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
  },
  statusPillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  detalleCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#EFE9DE',
    borderRadius: 20,
    padding: 18,
    marginTop: 12,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 3,
  },
  detalleTitulo: {
    color: '#1D2433',
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 14,
  },
  detalleFila: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 8,
  },
  detalleItemInfo: {
    flex: 1,
  },
  detalleItemNombre: {
    color: '#1D2433',
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 19,
  },
  detalleItemCantidad: {
    color: '#6B7280',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  detalleItemPrecio: {
    color: '#1D2433',
    fontSize: 14,
    fontWeight: '700',
  },
  detalleDivider: {
    height: 1,
    backgroundColor: '#EFE9DE',
    marginVertical: 10,
  },
  detalleTotalFila: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  detalleTotalLabel: {
    color: '#6B7280',
    fontSize: 14,
    fontWeight: '700',
  },
  detalleTotalMonto: {
    color: '#1D2433',
    fontSize: 18,
    fontWeight: '900',
  },
  listoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#DCFCE7',
    borderWidth: 1.5,
    borderColor: '#86EFAC',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 14,
    marginTop: 12,
  },
  listoBannerIconoWrap: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#166534',
    alignItems: 'center',
    justifyContent: 'center',
  },
  listoBannerIcono: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    lineHeight: 24,
  },
  listoBannerTextoWrap: {
    flex: 1,
    gap: 3,
  },
  listoBannerTitulo: {
    color: '#166534',
    fontSize: 15,
    fontWeight: '800',
    lineHeight: 20,
  },
  listoBannerTexto: {
    color: '#14532D',
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  instruccionCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginTop: 12,
  },
  instruccionIcono: {
    fontSize: 15,
    lineHeight: 19,
  },
  instruccionTexto: {
    flex: 1,
    color: '#1E3A8A',
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '600',
  },
  cancelBanner: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    marginBottom: 24,
  },
  cancelBannerText: {
    color: '#991B1B',
    fontSize: 13,
    fontWeight: '700',
  },
  timelineContainer: {
    paddingLeft: 8,
    marginTop: 24,
    marginBottom: 28,
  },
  timelineItem: {
    flexDirection: 'row',
  },
  indicatorContainer: {
    alignItems: 'center',
    width: 32,
    marginRight: 16,
  },
  circle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 2,
    backgroundColor: '#FAF7F2',
  },
  circleCompleted: {
    borderColor: '#0052CC',
    backgroundColor: '#0052CC',
  },
  circleActive: {
    borderColor: '#0052CC',
    borderWidth: 3,
    backgroundColor: '#FFFFFF',
  },
  circlePending: {
    borderColor: '#D1D5DB',
    backgroundColor: '#FAF7F2',
  },
  innerDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#0052CC',
  },
  line: {
    width: 2,
    flex: 1,
    minHeight: 45,
    marginVertical: -2,
    zIndex: 1,
  },
  lineCompleted: {
    backgroundColor: '#0052CC',
  },
  linePending: {
    backgroundColor: '#E5E7EB',
  },
  timelineContent: {
    flex: 1,
    paddingBottom: 32,
    paddingTop: 2,
  },
  stepTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#9CA3AF',
    marginBottom: 4,
  },
  stepTitleActive: {
    color: '#1D2433',
  },
  stepDescription: {
    fontSize: 13,
    color: '#6B7280',
    lineHeight: 19,
  },
  primaryButton: {
    backgroundColor: '#0052CC',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    shadowColor: '#0052CC',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 4,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  qrPendiente: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFE9DE',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  qrPendienteTexto: {
    color: '#6B7280',
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFE9DE',
    borderStyle: 'dashed',
    borderRadius: 18,
    paddingVertical: 48,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 10,
  },
  emptyIcon: {
    fontSize: 44,
  },
  emptyTitle: {
    color: '#1D2433',
    fontSize: 17,
    fontWeight: '800',
  },
  emptyText: {
    color: '#6B7280',
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
  },
});
