// src/app/(cliente)/mis-compras.tsx
//
// "Mis Compras" (INT4-50): historial de compras del cliente. La compra se
// clasifica en una sola sección según el estado de sus subcompras, con esta
// prioridad:
//   - En curso: al menos una orden sigue su ciclo de retiro (revisión, pago,
//     pagada o lista para retiro). Las órdenes "no retiradas" y "canceladas" no
//     cuentan como pendientes.
//   - No retirados: sin órdenes por retirar y al menos una no se alcanzó a
//     retirar (pendiente de revisión o final). Si además hay órdenes retiradas,
//     la tarjeta avisa "Parcialmente retirada".
//   - Retirados: sin pendientes ni no retiradas, y al menos una entregada. Una
//     orden cancelada junto a una retirada se avisa como "Parcialmente
//     cancelada".
//   - Canceladas: la compra está cancelada o todas sus órdenes lo están.
//
// Por cada compra muestra la fecha, el monto total y las órdenes que agrupa
// (campus, cafetería y folio). El estado se muestra por subcompra: el estado
// general de la compra solo describe el pago/revisión, no el retiro, así que no
// se duplica en la cabecera. Solo se añade un aviso cuando la compra mezcla
// resultados terminales (p. ej. "Parcialmente retirada"). Desde una compra
// pagada se puede abrir la boleta
// en PDF de cada orden (INT4-48, pantalla (cliente)/orden/[id]). Cada orden
// tiene acceso a su seguimiento en vivo (INT4-128, pantalla seguimientos).
//
// INT4-37: la pantalla es también donde el cliente confirma o cancela, tanto la
// compra completa como una orden puntual. Las acciones aparecen solo en los
// estados que lo permiten (puedeConfirmarCompra/puedeCancelarCompra y
// puedeConfirmarOrden/puedeCancelarOrden, en types/domain.ts). Cancelar pide
// confirmación en pantalla antes de llamar al backend, y mientras la llamada
// viaja el botón queda deshabilitado para no repetir la acción.
//
// El listado sale de GET /v1/compras (services/compras.ts). Se muestra el error
// normalizado (toApiError) si el gateway responde con problem+json, con botón
// de reintento. Se recarga al ganar foco y después de cada acción.

import { useCallback, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Presionable } from '../../components/Presionable';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AxiosError } from 'axios';

import { EstadoLista } from '../../components/EstadoLista';
import { listarCampus } from '../../services/catalog';
import { cancelarCompra, confirmarCompra, listarCompras } from '../../services/compras';
import { cancelarOrden, confirmarOrden } from '../../services/ordenes';
import { ApiProblem, toApiError } from '../../services/httpClient';
import { tokens } from '../../theme/tokens';
import { visualEstadoOrdenCliente } from '../../utils/estadosOrden';
import {
  esEstadoOrdenNoRetirado,
  puedeCancelarCompra,
  puedeCancelarOrden,
  puedeConfirmarCompra,
  puedeConfirmarOrden,
  type Campus,
  type Compra,
  type EstadoOrden,
  type Orden,
} from '../../types/domain';

// Etiqueta del estado de una subcompra para el historial del cliente. "Pagado"
// se expresa como espera de retiro; los no retirados se unifican en "No
// Retirado" porque el cliente no necesita ver la revisión interna.
function etiquetaEstadoOrdenCliente(estado: EstadoOrden): string {
  if (estado === 'pagado') {
    return '🔵 Esperando confirmación de retiro';
  }
  return visualEstadoOrdenCliente(estado).etiqueta;
}

function formatoMonto(monto: number): string {
  return `$${monto.toLocaleString('es-CL')}`;
}

// Fecha y hora como "dd/mm/aaaa · HH:mm". Se arma a mano (sin Intl) para que se
// vea igual en iOS y Android. Si la fecha falta o es inválida devuelve null.
function formatoFechaHora(iso?: string | null): string | null {
  if (!iso) {
    return null;
  }
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) {
    return null;
  }
  const dos = (n: number): string => String(n).padStart(2, '0');
  return `${dos(fecha.getDate())}/${dos(fecha.getMonth() + 1)}/${fecha.getFullYear()} · ${dos(
    fecha.getHours()
  )}:${dos(fecha.getMinutes())}`;
}

// Fecha de la compra: la propia, o la de su primera orden, o la del pago.
function fechaDeCompra(compra: Compra): string | null {
  return formatoFechaHora(compra.pago?.creadoAt);
}

// La boleta existe para las órdenes de una compra pagada (INT4-48).
function puedeVerBoleta(compra: Compra): boolean {
  return compra.estado === 'pagado';
}

// El backend de compras devuelve la cafetería de cada orden pero no su campus
// (OrdenResponse no expone campusId/campusNombre). GET /v1/catalog/campus sí
// trae las cafeterías de cada sede, así que se arma un índice cafeteriaId →
// nombre de campus para mostrar «Campus · Cafetería» por orden. Una compra
// puede agrupar órdenes de sedes distintas, por eso el campus se resuelve por
// orden y nunca como una etiqueta única de la tarjeta.
function indiceCampusPorCafeteria(campus: Campus[]): Record<string, string> {
  const indice: Record<string, string> = {};
  for (const sede of campus) {
    for (const cafeteria of sede.cafeterias ?? []) {
      indice[cafeteria.id] = sede.nombre;
    }
  }
  return indice;
}

// --- Secciones del historial --------------------------------------------------

type Seccion = 'vigentes' | 'retirados' | 'no_retirados' | 'canceladas';

const SECCIONES: { clave: Seccion; etiqueta: string }[] = [
  { clave: 'vigentes', etiqueta: 'En curso' },
  { clave: 'retirados', etiqueta: 'Retirados' },
  { clave: 'no_retirados', etiqueta: 'No retirados' },
  { clave: 'canceladas', etiqueta: 'Canceladas' },
];

const MENSAJE_SECCION_VACIA: Record<Seccion, string> = {
  vigentes: 'No tienes compras en curso.',
  retirados: 'Aún no tienes pedidos retirados.',
  no_retirados: 'No tienes pedidos sin retirar.',
  canceladas: 'No tienes compras canceladas.',
};

// Una orden está "por retirar" mientras no haya llegado a un estado final:
// entregada, no retirada (en revisión o final) o cancelada.
function ordenPorRetirar(orden: Orden): boolean {
  return (
    orden.estado !== 'entregado' &&
    orden.estado !== 'cancelado' &&
    !esEstadoOrdenNoRetirado(orden.estado)
  );
}

function seccionDeCompra(compra: Compra): Seccion {
  // Una compra cancelada es terminal: no entra al ciclo de retiro y no debe
  // confundirse con una compra que no se alcanzó a retirar.
  if (compra.estado === 'cancelado') {
    return 'canceladas';
  }
  // Sin órdenes cargadas todavía no hay nada que clasificar como retirado.
  if (compra.ordenes.length === 0) {
    return 'vigentes';
  }
  // Mientras algo siga en curso la compra está vigente, aunque otra subcompra
  // ya se haya retirado o no se haya retirado.
  if (compra.ordenes.some(ordenPorRetirar)) {
    return 'vigentes';
  }
  // Sin pendientes manda lo que no se alcanzó a retirar. Una compra mixta
  // (retirada + no retirada) queda aquí y la tarjeta avisa "Parcialmente
  // retirada" para no ocultar la parte que sí se retiró.
  if (compra.ordenes.some((o) => esEstadoOrdenNoRetirado(o.estado))) {
    return 'no_retirados';
  }
  // Quedan solo órdenes terminales: si alguna se entregó, la compra se retiró.
  // Las canceladas que la acompañan se avisan como "Parcialmente cancelada".
  if (compra.ordenes.some((o) => o.estado === 'entregado')) {
    return 'retirados';
  }
  // Todas las órdenes quedaron canceladas sin pasar por el retiro.
  return 'canceladas';
}

// Etiqueta derivada para compras mixtas: la sección elige el hecho dominante,
// pero la tarjeta no debe ocultar que otra subcompra terminó distinto. Solo se
// muestra cuando hay una mezcla real de estados terminales.
function etiquetaMixtaCompra(compra: Compra): string | null {
  const hayEntregada = compra.ordenes.some((o) => o.estado === 'entregado');
  const hayNoRetirada = compra.ordenes.some((o) => esEstadoOrdenNoRetirado(o.estado));
  const hayCancelada = compra.ordenes.some((o) => o.estado === 'cancelado');

  if (hayEntregada && hayNoRetirada) {
    return 'Parcialmente retirada';
  }
  if (hayEntregada && hayCancelada) {
    return 'Parcialmente cancelada';
  }
  if (hayNoRetirada && hayCancelada) {
    return 'Parcialmente cancelada';
  }
  return null;
}

// INT4-37: qué botón se está ejecutando. Se guarda el id también para poder
// mostrar el spinner solo en el botón pulsado y no en los demás de la lista.
type AccionEnCurso = {
  ambito: 'compra' | 'orden';
  tipo: 'confirmar' | 'cancelar';
  id: string;
};

function claveAccion(ambito: AccionEnCurso['ambito'], id: string): string {
  return `${ambito}:${id}`;
}

export default function MisComprasScreen() {
  const router = useRouter();
  // null = aún cargando el listado inicial.
  const [compras, setCompras] = useState<Compra[] | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  // cafeteriaId → nombre del campus, resuelto desde el catálogo. Es un dato de
  // apoyo: si el catálogo falla, la fila muestra la cafetería sin campus.
  const [campusPorCafeteria, setCampusPorCafeteria] = useState<Record<string, string>>({});
  const [seccion, setSeccion] = useState<Seccion>('vigentes');

  // Estado de las acciones del cliente (INT4-37).
  const [accion, setAccion] = useState<AccionEnCurso | null>(null);
  // Clave de la cancelación que espera confirmación en pantalla ("compra:<id>"
  // u "orden:<id>"); null = no hay ninguna esperando.
  const [cancelacionPorConfirmar, setCancelacionPorConfirmar] = useState<string | null>(null);
  const [mensajeAccion, setMensajeAccion] = useState<string | null>(null);
  const [errorAccion, setErrorAccion] = useState<string | null>(null);

  const recargar = useCallback(async (): Promise<void> => {
    try {
      const lista = await listarCompras();
      setCompras(lista);
      setErrorCarga(null);
    } catch (error) {
      const apiError = toApiError(error as AxiosError<ApiProblem>);
      setCompras(null);
      setErrorCarga(apiError.message);
    }
  }, []);

  // El catálogo de campus se pide aparte del historial: es "mejor esfuerzo".
  // Si el gateway del catálogo no responde, las compras se siguen mostrando y
  // la fila cae al nombre de la cafetería sin el campus.
  const cargarCampus = useCallback(async (): Promise<void> => {
    try {
      const lista = await listarCampus();
      setCampusPorCafeteria(indiceCampusPorCafeteria(lista));
    } catch {
      // Sin campus el historial sigue siendo útil: no se rompe la pantalla.
    }
  }, []);

  // Se recarga al ganar foco: refleja compras creadas en el flujo de pago y el
  // catálogo de sedes vigente.
  useFocusEffect(
    useCallback(() => {
      void recargar();
      void cargarCampus();
    }, [recargar, cargarCampus])
  );

  const reintentar = (): void => {
    void recargar();
  };

  // Ejecuta la acción contra el backend y recarga el historial para mostrar el
  // estado que devuelve. Con una acción en vuelo se ignoran los toques: evita
  // confirmar dos veces o cancelar una compra que ya quedó cancelada.
  const ejecutarAccion = useCallback(
    async (
      ambito: AccionEnCurso['ambito'],
      tipo: AccionEnCurso['tipo'],
      id: string
    ): Promise<void> => {
      if (accion) {
        return;
      }

      setAccion({ ambito, tipo, id });
      setMensajeAccion(null);
      setErrorAccion(null);
      setCancelacionPorConfirmar(null);

      const esCompra = ambito === 'compra';
      const etiqueta = esCompra ? 'la compra' : 'el pedido';

      try {
        if (tipo === 'confirmar') {
          if (esCompra) {
            await confirmarCompra(id);
          } else {
            await confirmarOrden(id);
          }
        } else if (esCompra) {
          await cancelarCompra(id);
        } else {
          await cancelarOrden(id);
        }

        setMensajeAccion(
          tipo === 'confirmar'
            ? `Confirmaste ${etiqueta}. Te avisaremos cuando cambie el estado.`
            : `Cancelaste ${etiqueta}. No se cobró nada por esta acción.`
        );
        await recargar();
      } catch (error) {
        const apiError = toApiError(error as AxiosError<ApiProblem>);
        setErrorAccion(apiError.message);
      } finally {
        setAccion(null);
      }
    },
    [accion, recargar]
  );

  // Cancelar pide confirmación en pantalla antes de tocar el backend: es una
  // acción que el usuario no puede deshacer desde la app.
  const pedirCancelacion = useCallback((ambito: AccionEnCurso['ambito'], id: string): void => {
    setMensajeAccion(null);
    setErrorAccion(null);
    setCancelacionPorConfirmar(claveAccion(ambito, id));
  }, []);

  const abrirBoleta = useCallback(
    (orden: Orden): void => {
      router.push({
        pathname: '/(cliente)/orden/[id]',
        params: { id: orden.ordenId, estado: orden.estado, creadoAt: orden.creadoAt ?? '' },
      });
    },
    [router]
  );

  // INT4-128: la orden en vivo también se abre desde el historial. Se pasan
  // ambos ids para que seguimientos pueda consultar la compra/orden por HTTP y
  // suscribirse al WebSocket sin depender de un estado guardado en params.
  const abrirSeguimiento = useCallback(
    (compra: Compra, orden: Orden): void => {
      router.push({
        pathname: '/(cliente)/seguimientos',
        params: { compraId: compra.compraId, ordenId: orden.ordenId },
      });
    },
    [router]
  );

  const seleccionarSeccion = (nueva: Seccion): void => {
    setSeccion(nueva);
    setCancelacionPorConfirmar(null);
  };

  const todasLasCompras = compras ?? [];
  const comprasDeSeccion = todasLasCompras.filter((c) => seccionDeCompra(c) === seccion);
  const conteo = (s: Seccion): number =>
    todasLasCompras.filter((c) => seccionDeCompra(c) === s).length;

  let contenido: ReactNode;
  if (errorCarga !== null) {
    contenido = (
      <EstadoLista
        variante="error"
        icono="🛍️"
        titulo="No pudimos cargar tu historial"
        mensaje={errorCarga}
        accion={{ etiqueta: 'Reintentar', onPress: reintentar, testID: 'reintentar-compras' }}
        testID="compras-error"
        style={styles.tarjetaEstado}
      />
    );
  } else if (compras === null) {
    contenido = (
      <View style={styles.centrado}>
        <ActivityIndicator size="large" color="#0052CC" testID="compras-cargando" />
      </View>
    );
  } else if (compras.length === 0) {
    contenido = (
      <EstadoLista
        icono="🛍️"
        titulo="Aún no tienes compras"
        mensaje="Cuando realices una compra en el carrito, tu historial aparecerá aquí con sus boletas."
        accion={{
          etiqueta: 'Ir al catálogo',
          onPress: () => router.push('/(cliente)'),
          testID: 'compras-vacio-accion',
        }}
        testID="compras-vacio"
        style={styles.tarjetaEstado}
      />
    );
  } else {
    contenido = (
      <View style={styles.listaWrapper}>
        <View style={styles.tabs} testID="compras-secciones">
          {SECCIONES.map((s) => {
            const activa = seccion === s.clave;
            return (
              <Presionable
                key={s.clave}
                style={[styles.tab, activa && styles.tabActiva]}
                onPress={() => seleccionarSeccion(s.clave)}
                testID={`compras-tab-${s.clave}`}
              >
                <Text style={[styles.tabTexto, activa && styles.tabTextoActivo]}>
                  {s.etiqueta} ({conteo(s.clave)})
                </Text>
              </Presionable>
            );
          })}
        </View>

        <ScrollView
          contentContainerStyle={styles.contenido}
          showsVerticalScrollIndicator={false}
          testID="lista-compras"
        >
          {mensajeAccion ? (
            <View style={styles.bannerExito} testID="compras-accion-mensaje">
              <Text style={styles.bannerExitoTexto}>{mensajeAccion}</Text>
            </View>
          ) : null}

          {errorAccion ? (
            <View style={styles.bannerError} testID="compras-accion-error">
              <Text style={styles.bannerErrorTitulo}>No pudimos completar la acción</Text>
              <Text style={styles.bannerErrorTexto}>{errorAccion}</Text>
            </View>
          ) : null}

          {comprasDeSeccion.length === 0 ? (
            <Text style={styles.seccionVacia} testID="compras-seccion-vacia">
              {MENSAJE_SECCION_VACIA[seccion]}
            </Text>
          ) : null}

          {comprasDeSeccion.map((compra) => {
            const conBoleta = puedeVerBoleta(compra);
            const puedeConfirmar = puedeConfirmarCompra(compra.estado);
            const puedeCancelar = puedeCancelarCompra(compra.estado);
            const hayAcciones = puedeConfirmar || puedeCancelar;
            const etiquetaMixta = etiquetaMixtaCompra(compra);
            return (
              <View
                key={compra.compraId}
                style={styles.tarjeta}
                testID={`compra-item-${compra.compraId}`}
              >
                <View style={styles.compraTop}>
                  <View style={styles.compraTopInfo}>
                    <Text
                      style={styles.compraPedido}
                      numberOfLines={1}
                      ellipsizeMode="middle"
                      testID={`compra-pedido-${compra.compraId}`}
                    >
                      Pedido #{compra.compraId}
                    </Text>
                    <Text style={styles.compraFecha} numberOfLines={1}>
                      {fechaDeCompra(compra) ?? 'Sin fecha'}
                    </Text>
                  </View>
                  {/* Compras mixtas: la sección elige el hecho dominante, pero
                      la tarjeta avisa que otra subcompra terminó distinto. */}
                  {etiquetaMixta ? (
                    <View style={styles.mezclaPill} testID={`compra-mezcla-${compra.compraId}`}>
                      <Text style={styles.mezclaPillTexto}>{etiquetaMixta}</Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.compraTotal}>
                  <Text style={styles.totalLabel}>Total</Text>
                  <Text style={styles.totalMonto}>{formatoMonto(compra.montoTotal)}</Text>
                </View>

                <View style={styles.ordenes}>
                  {compra.ordenes.map((orden, i) => (
                    <View key={orden.ordenId}>
                      <View style={[styles.ordenFila, i > 0 && styles.ordenFilaBorde]}>
                        {/* 1ª línea: campus · cafetería (resuelto por orden,
                            porque una compra puede agrupar sedes distintas). */}
                        <Text style={styles.ordenCafeteria} numberOfLines={2}>
                          {campusPorCafeteria[orden.cafeteriaId] ? (
                            <Text style={styles.ordenCampus}>
                              {campusPorCafeteria[orden.cafeteriaId]} ·{' '}
                            </Text>
                          ) : null}
                          {orden.cafeteriaNombre || 'Cafetería'}
                        </Text>
                        {/* 2ª línea: folio. */}
                        <Text style={styles.ordenFolio} numberOfLines={1}>
                          Folio #{orden.codigoOrden}
                        </Text>
                        {/* 3ª línea: estado de esta subcompra, con su color y
                            emoji canónicos. */}
                        <View
                          style={[
                            styles.estadoOrdenPill,
                            { backgroundColor: visualEstadoOrdenCliente(orden.estado).fondo },
                          ]}
                        >
                          <Text
                            style={[
                              styles.estadoOrdenPillTexto,
                              { color: visualEstadoOrdenCliente(orden.estado).texto },
                            ]}
                          >
                            {etiquetaEstadoOrdenCliente(orden.estado)}
                          </Text>
                        </View>
                        {/* 4ª línea: acciones de la subcompra, en dos columnas
                            iguales para que la tarjeta quede simétrica. */}
                        <View style={styles.ordenBotones}>
                          <Presionable
                            style={styles.btnBoleta}
                            onPress={() => abrirSeguimiento(compra, orden)}
                            testID={`seguir-orden-${orden.ordenId}`}
                          >
                            <Text style={styles.btnBoletaTexto}>Seguimiento</Text>
                          </Presionable>
                          {conBoleta ? (
                            <Presionable
                              style={styles.btnBoleta}
                              onPress={() => abrirBoleta(orden)}
                              testID={`boleta-orden-${orden.ordenId}`}
                            >
                              <Text style={styles.btnBoletaTexto}>Boleta</Text>
                            </Presionable>
                          ) : (
                            <View style={styles.ordenMontoSlot}>
                              <Text style={styles.ordenMonto}>
                                {formatoMonto(orden.montoTotal)}
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>

                      {/* INT4-37: acciones sobre ESTA orden. Una orden pagada o ya
                          entregada no ofrece nada: la cafetería ya la preparó y no
                          le corresponde cancelar al cliente. */}
                      {(puedeConfirmarOrden(orden.estado) || puedeCancelarOrden(orden.estado)) && (
                        <View style={styles.acciones} testID={`orden-acciones-${orden.ordenId}`}>
                          {puedeConfirmarOrden(orden.estado) ? (
                            <Presionable
                              style={[
                                styles.btnAccion,
                                styles.btnAccionPrimario,
                                accion !== null && styles.btnAccionDeshabilitado,
                              ]}
                              onPress={() =>
                                void ejecutarAccion('orden', 'confirmar', orden.ordenId)
                              }
                              disabled={accion !== null}
                              testID={`orden-confirmar-${orden.ordenId}`}
                            >
                              {accion?.ambito === 'orden' &&
                              accion.id === orden.ordenId &&
                              accion.tipo === 'confirmar' ? (
                                <ActivityIndicator
                                  size="small"
                                  color="#FFFFFF"
                                  testID={`orden-confirmar-cargando-${orden.ordenId}`}
                                />
                              ) : (
                                <Text style={styles.btnAccionPrimarioTexto}>
                                  ✓ Confirmar pedido
                                </Text>
                              )}
                            </Presionable>
                          ) : null}

                          {puedeCancelarOrden(orden.estado) &&
                            (cancelacionPorConfirmar === claveAccion('orden', orden.ordenId) ? (
                              <View
                                style={styles.confirmacion}
                                testID={`orden-confirmacion-cancelar-${orden.ordenId}`}
                              >
                                <Text style={styles.confirmacionTexto}>
                                  ¿Cancelar el pedido #{orden.codigoOrden}?
                                </Text>
                                <View style={styles.confirmacionBotones}>
                                  <Presionable
                                    style={[
                                      styles.btnAccion,
                                      styles.btnAccionPeligro,
                                      accion !== null && styles.btnAccionDeshabilitado,
                                    ]}
                                    onPress={() =>
                                      void ejecutarAccion('orden', 'cancelar', orden.ordenId)
                                    }
                                    disabled={accion !== null}
                                    testID={`orden-confirmar-cancelacion-${orden.ordenId}`}
                                  >
                                    {accion?.ambito === 'orden' &&
                                    accion.id === orden.ordenId &&
                                    accion.tipo === 'cancelar' ? (
                                      <ActivityIndicator
                                        size="small"
                                        color="#FFFFFF"
                                        testID={`orden-cancelar-cargando-${orden.ordenId}`}
                                      />
                                    ) : (
                                      <Text style={styles.btnAccionPeligroTexto}>Sí, cancelar</Text>
                                    )}
                                  </Presionable>
                                  <Presionable
                                    style={styles.btnAccion}
                                    onPress={() => setCancelacionPorConfirmar(null)}
                                    testID={`orden-mantener-${orden.ordenId}`}
                                  >
                                    <Text style={styles.btnAccionTexto}>No, mantener</Text>
                                  </Presionable>
                                </View>
                              </View>
                            ) : (
                              <Presionable
                                style={[
                                  styles.btnAccion,
                                  styles.btnAccionPeligro,
                                  accion !== null && styles.btnAccionDeshabilitado,
                                ]}
                                onPress={() => pedirCancelacion('orden', orden.ordenId)}
                                disabled={accion !== null}
                                testID={`orden-cancelar-${orden.ordenId}`}
                              >
                                <Text style={styles.btnAccionPeligroTexto}>Cancelar pedido</Text>
                              </Presionable>
                            ))}
                        </View>
                      )}
                    </View>
                  ))}
                </View>

                {/* INT4-37: acciones sobre la COMPRA COMPLETA (sus pedidos
                    incluidos). Solo aparecen mientras la compra lo permita: si ya
                    está pagada o cancelada, la tarjeta queda como histórico. */}
                {hayAcciones ? (
                  <View style={styles.acciones} testID={`compra-acciones-${compra.compraId}`}>
                    {puedeConfirmar ? (
                      <Presionable
                        style={[
                          styles.btnAccion,
                          styles.btnAccionPrimario,
                          accion !== null && styles.btnAccionDeshabilitado,
                        ]}
                        onPress={() => void ejecutarAccion('compra', 'confirmar', compra.compraId)}
                        disabled={accion !== null}
                        testID={`compra-confirmar-${compra.compraId}`}
                      >
                        {accion?.ambito === 'compra' &&
                        accion.id === compra.compraId &&
                        accion.tipo === 'confirmar' ? (
                          <ActivityIndicator
                            size="small"
                            color="#FFFFFF"
                            testID={`compra-confirmar-cargando-${compra.compraId}`}
                          />
                        ) : (
                          <Text style={styles.btnAccionPrimarioTexto}>✓ Confirmar compra</Text>
                        )}
                      </Presionable>
                    ) : null}

                    {puedeCancelar ? (
                      cancelacionPorConfirmar === claveAccion('compra', compra.compraId) ? (
                        <View
                          style={styles.confirmacion}
                          testID={`compra-confirmar-cancelacion-${compra.compraId}`}
                        >
                          <Text style={styles.confirmacionTexto}>
                            ¿Cancelar la compra completa y todos sus pedidos?
                          </Text>
                          <View style={styles.confirmacionBotones}>
                            <Presionable
                              style={[
                                styles.btnAccion,
                                styles.btnAccionPeligro,
                                accion !== null && styles.btnAccionDeshabilitado,
                              ]}
                              onPress={() =>
                                void ejecutarAccion('compra', 'cancelar', compra.compraId)
                              }
                              disabled={accion !== null}
                              testID={`compra-cancelar-confirmado-${compra.compraId}`}
                            >
                              {accion?.ambito === 'compra' &&
                              accion.id === compra.compraId &&
                              accion.tipo === 'cancelar' ? (
                                <ActivityIndicator
                                  size="small"
                                  color="#FFFFFF"
                                  testID={`compra-cancelar-cargando-${compra.compraId}`}
                                />
                              ) : (
                                <Text style={styles.btnAccionPeligroTexto}>Sí, cancelar</Text>
                              )}
                            </Presionable>
                            <Presionable
                              style={styles.btnAccion}
                              onPress={() => setCancelacionPorConfirmar(null)}
                              testID={`compra-mantener-${compra.compraId}`}
                            >
                              <Text style={styles.btnAccionTexto}>No, mantener</Text>
                            </Presionable>
                          </View>
                        </View>
                      ) : (
                        <Presionable
                          style={[
                            styles.btnAccion,
                            styles.btnAccionPeligro,
                            accion !== null && styles.btnAccionDeshabilitado,
                          ]}
                          onPress={() => pedirCancelacion('compra', compra.compraId)}
                          disabled={accion !== null}
                          testID={`compra-cancelar-${compra.compraId}`}
                        >
                          <Text style={styles.btnAccionPeligroTexto}>✕ Cancelar compra</Text>
                        </Presionable>
                      )
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.pantalla} edges={['top']}>
      {/* INT4-145: Mis compras se abre desde Perfil (antes era un tab) y
          necesita salir sin depender de la barra inferior. */}
      <Presionable
        style={styles.botonVolver}
        onPress={() => router.back()}
        testID="mis-compras-volver"
      >
        <Text style={styles.botonVolverTexto}>← Volver</Text>
      </Presionable>
      <View style={styles.header}>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>HISTORIAL</Text>
        </View>
        <Text style={styles.title}>Mis Compras</Text>
        <Text style={styles.subtitle}>Revisa tus compras y descarga tus boletas.</Text>
      </View>

      {contenido}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  pantalla: {
    flex: 1,
    backgroundColor: '#FAF7F2',
  },
  botonVolver: {
    alignSelf: 'flex-start',
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  botonVolverTexto: {
    color: '#0052CC',
    fontSize: 13,
    fontWeight: '700',
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 4,
  },
  badge: {
    alignSelf: 'flex-start',
    backgroundColor: '#FFF8DF',
    borderWidth: 1,
    borderColor: '#F3DC87',
    borderRadius: 14,
    paddingHorizontal: 9,
    paddingVertical: 4,
    marginBottom: 8,
  },
  badgeText: {
    color: '#B28300',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  title: {
    color: '#0052CC',
    fontSize: 24,
    fontWeight: '900',
    letterSpacing: -0.5,
    marginBottom: 4,
  },
  subtitle: {
    color: '#6B7280',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 12,
  },
  centrado: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  listaWrapper: {
    flex: 1,
  },
  contenido: {
    paddingHorizontal: 20,
    paddingBottom: 32,
    gap: 14,
  },

  // Selector de secciones: En curso / Retirados / No retirados / Canceladas.
  // Cuatro secciones: se acomodan en dos filas para que el texto y los
  // conteos no queden apretados en pantallas angostas.
  tabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: '#F3EEE6',
    borderRadius: 14,
    padding: 4,
    gap: 4,
    marginHorizontal: 20,
    marginBottom: 12,
  },
  tab: {
    flexGrow: 1,
    flexBasis: '45%',
    paddingVertical: 9,
    borderRadius: 10,
    alignItems: 'center',
  },
  tabActiva: {
    backgroundColor: '#FFFFFF',
  },
  tabTexto: {
    color: '#6B7280',
    fontSize: 11,
    fontWeight: '700',
  },
  tabTextoActivo: {
    color: '#0052CC',
    fontWeight: '800',
  },
  seccionVacia: {
    color: '#6B7280',
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: 24,
  },

  tarjeta: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#EFE9DE',
    borderRadius: 20,
    padding: 18,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 3,
  },
  // Cabecera en columna: pedido + fecha y, solo si la compra es mixta, el
  // aviso derivado ("Parcialmente retirada"). El estado real vive en cada
  // subcompra.
  compraTop: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#EFE9DE',
    borderStyle: 'dashed',
    paddingBottom: 14,
  },
  compraTopInfo: {
    alignSelf: 'stretch',
  },
  // N° de pedido: dato secundario, pequeño y tenue, sobre la fecha.
  compraPedido: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.3,
    marginBottom: 3,
  },
  compraFecha: {
    color: '#1D2433',
    fontSize: 17,
    fontWeight: '800',
  },
  // Aviso de compra mixta (p. ej. una subcompra retirada y otra no). Es un
  // dato de apoyo: no reemplaza el estado de cada subcompra.
  mezclaPill: {
    alignSelf: 'flex-start',
    backgroundColor: '#FEF3C7',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  mezclaPillTexto: {
    color: '#92400E',
    fontSize: 11,
    fontWeight: '800',
  },
  compraTotal: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
  },
  totalLabel: {
    color: '#6B7280',
    fontSize: 13,
    fontWeight: '700',
  },
  totalMonto: {
    color: '#1D2433',
    fontSize: 18,
    fontWeight: '900',
  },
  ordenes: {
    borderTopWidth: 1,
    borderTopColor: '#EFE9DE',
    paddingTop: 4,
  },
  // Cada subcompra se apila en cuatro líneas: campus/cafetería, folio,
  // estado y botones. Las filas crecen lo necesario para no apretar el texto.
  ordenFila: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 6,
    paddingVertical: 14,
  },
  ordenFilaBorde: {
    borderTopWidth: 1,
    borderTopColor: '#F3EEE6',
  },
  // Campus: dato secundario dentro de la misma línea «Campus · Cafetería».
  ordenCampus: {
    color: '#6B7280',
    fontSize: 12,
    fontWeight: '600',
  },
  // Cafetería: el dato principal de la línea, grande.
  ordenCafeteria: {
    color: '#1D2433',
    fontSize: 16,
    fontWeight: '800',
    lineHeight: 21,
  },
  // Folio: dato secundario, pequeño y tenue.
  ordenFolio: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  // Estado de la subcompra: pill con el color y el emoji canónicos.
  estadoOrdenPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  estadoOrdenPillTexto: {
    fontSize: 11,
    fontWeight: '800',
  },
  // Botones de la subcompra: dos columnas iguales (simetría).
  ordenBotones: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 8,
    marginTop: 2,
  },
  btnBoleta: {
    flex: 1,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnBoletaTexto: {
    color: '#0052CC',
    fontSize: 12,
    fontWeight: '800',
  },
  // Cuando la compra aún no está pagada no hay boleta: el monto ocupa la
  // segunda columna con el mismo tamaño que el botón, para no romper la grilla.
  ordenMontoSlot: {
    flex: 1,
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#F3F4F6',
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ordenMonto: {
    color: '#6B7280',
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  // INT4-110: la tarjeta de estado conserva el margen lateral de la pantalla.
  tarjetaEstado: {
    marginHorizontal: tokens.espaciado['2xl'],
  },

  // INT4-37: acciones de confirmar/cancelar (compra completa u orden puntual).
  acciones: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: '#EFE9DE',
    paddingTop: 12,
    marginTop: 2,
  },
  confirmacion: {
    flex: 1,
    gap: 8,
  },
  confirmacionTexto: {
    color: '#6B7280',
    fontSize: 12,
    lineHeight: 17,
  },
  confirmacionBotones: {
    flexDirection: 'row',
    gap: 8,
  },
  btnAccion: {
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#DBEAFE',
    backgroundColor: '#EFF6FF',
    paddingVertical: 9,
    paddingHorizontal: 14,
    alignItems: 'center',
    minWidth: 96,
  },
  btnAccionPrimario: {
    backgroundColor: '#0052CC',
    borderColor: '#0052CC',
  },
  btnAccionPrimarioTexto: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  btnAccionPeligro: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  btnAccionPeligroTexto: {
    color: '#B91C1C',
    fontSize: 12,
    fontWeight: '800',
  },
  btnAccionTexto: {
    color: '#1E40AF',
    fontSize: 12,
    fontWeight: '800',
  },
  btnAccionDeshabilitado: {
    opacity: 0.6,
  },

  // Avisos del resultado de la acción (éxito o error del backend).
  bannerExito: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 12,
    padding: 12,
  },
  bannerExitoTexto: {
    color: '#065F46',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  bannerError: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 12,
    padding: 12,
  },
  bannerErrorTitulo: {
    color: '#B91C1C',
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 2,
  },
  bannerErrorTexto: {
    color: '#991B1B',
    fontSize: 13,
    lineHeight: 18,
  },
});
