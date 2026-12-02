// src/app/(cliente)/producto/[id].tsx
//
// Detalle de un producto (INT4-30). Muestra un producto del campus activo con
// todas sus ofertas (una por cafetería de esa sede), deja elegir dónde retirar
// y con qué cantidad, y muestra el total real de esa oferta.
//
// INT4-31: las cafeterías se comparan por precio, así que la lista va siempre de
// menor a mayor, sin control de orden en pantalla.
//
// INT4-32: el botón de agregar ya no navega al carrito, lo que hace es sumar la
// oferta elegida al carrito global (context/CarritoContext).
// Al agregar se muestra un aviso con el producto y la cantidad que entraron, y se
// va solo a los dos segundos. El mockup no tiene nada de esto, pero el botón ya
// no salta de pantalla: sin una confirmación, no hay forma de saber que el
// traslado al carrito ocurrió. El carrito (INT4-33) sigue siendo donde el usuario
// revisa y cambia lo que compró.
//
// INT4-53: cada oferta agotada muestra su botón "Seguir"/"Siguiendo". El alta
// usa POST /v1/catalog/seguimientos con la cafetería de esa oferta, la baja usa
// DELETE con el id, y al cargar se consulta el listado para no duplicar ni
// mentir sobre un seguimiento ya creado en otra pantalla.
//
// Los datos salen de services/catalog.ts, que habla con el Catalog-service:
//   - GET /v1/catalog/productos?campusId=         → el producto dentro de la
//     página del campus (no existe GET /productos/{id}, así que el detalle se
//     arma cruzando el listado con las ofertas).
//   - GET /v1/catalog/productos/{id}/ofertas?campusId= → una oferta por
//     cafetería de esa sede.
//   - GET /v1/catalog/categorias                   → para poner el nombre de la
//     categoría en la pastilla (Producto solo trae categoriaId).
// El backend ya expone esos controllers: la pantalla consume el contrato real y
// muestra el error normalizado (toApiError) con botón de reintento, sin fallback
// a datos hardcodeados.
//
// Los tipos vienen de src/types/domain.ts. El precio y el stock se leen de la
// Oferta elegida: Producto no tiene precio propio. La dirección que se muestra
// en cada oferta es la del campus (Cafeteria no tiene dirección propia en el
// modelo), y solo se ofrece una cafetería si su Oferta está disponible.
//
// Diseño: identidad visual del rol cliente (fondo #FAF7F2, azul #0052CC,
// acentos amarillos y bordes cálidos) replicada del mockup web.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Presionable } from '../../../components/Presionable';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AxiosError } from 'axios';

import {
  leerCampusSeleccionado,
  listarCategorias,
  obtenerProducto,
  ordenarOfertasPorPrecio,
} from '../../../services/catalog';
import { ApiProblem, toApiError } from '../../../services/httpClient';
import {
  crearSeguimiento,
  eliminarSeguimiento,
  listarSeguimientos,
} from '../../../services/seguimientos';
import { useCarrito } from '../../../context/CarritoContext';
import { Esqueleto, EsqueletoPulso } from '../../../components/Esqueleto';
import { tokens } from '../../../theme/tokens';
import type { Campus, Categoria, Oferta, Producto, Seguimiento } from '../../../types/domain';

function formatearPrecio(precio: number): string {
  return `$${precio.toLocaleString('es-CL')}`;
}

// Una oferta está agotada si el backend la marca como no disponible o si no
// queda stock. Tolera null porque antes de elegir cafetería no hay ninguna.
function estaAgotada(oferta: Oferta | null): boolean {
  return !oferta || !oferta.disponible || oferta.stock <= 0;
}

// Cuánto queda en pantalla el aviso de "agregado al carrito" antes de irse solo.
const AVISO_MS = 2000;

export default function DetalleProductoScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [campus, setCampus] = useState<Campus | null>(null);
  const [producto, setProducto] = useState<Producto | null>(null);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [ofertaElegida, setOfertaElegida] = useState<string | null>(null);
  const [cantidad, setCantidad] = useState(1);

  // INT4-53: el listado inicial decide qué botones arrancan en "Siguiendo".
  // La cafetería en curso evita duplicar altas si el usuario toca dos veces.
  const [seguimientos, setSeguimientos] = useState<Seguimiento[]>([]);
  const [seguimientoPendiente, setSeguimientoPendiente] = useState<string | null>(null);
  const [errorSeguimiento, setErrorSeguimiento] = useState<string | null>(null);

  const { agregar: agregarItem, quitar, cantidadDe, unidades } = useCarrito();

  // Confirmación de que el producto entró al carrito. Vive en la pantalla y no
  // en CarritoContext a propósito: el carrito global guarda lo que se compró,
  // esto solo avisa que la acción pasó. Se va solo con la animación, sin
  // setTimeout y sin que el usuario tenga que tocar nada.
  const [aviso, setAviso] = useState<string | null>(null);
  // El Animated.Value va en useState y no en un ref porque el render lo lee
  // para la opacidad, y el compilador de React no deja tocar un ref durante el
  // render. El inicializador perezoso lo crea una sola vez, igual que un ref.
  const [opacidadAviso] = useState(() => new Animated.Value(0));
  const animacionAviso = useRef<Animated.CompositeAnimation | null>(null);

  const mostrarAviso = useCallback(
    (texto: string) => {
      // Agregar dos veces seguidas reinicia la cuenta del aviso en vez de dejar
      // el anterior a medio camino.
      animacionAviso.current?.stop();
      setAviso(texto);
      opacidadAviso.setValue(0);
      animacionAviso.current = Animated.sequence([
        Animated.timing(opacidadAviso, { toValue: 1, duration: 160, useNativeDriver: true }),
        Animated.delay(AVISO_MS),
        Animated.timing(opacidadAviso, { toValue: 0, duration: 200, useNativeDriver: true }),
      ]);
      animacionAviso.current.start(({ finished }) => {
        // finished=false si el aviso se reinició o si la pantalla se cerró: en
        // ese caso corre su propia cuenta y este callback no debe borrarlo.
        if (finished) setAviso(null);
      });
    },
    [opacidadAviso]
  );

  // La animación se frena al desmontar: si no, el callback de cierre intentaría
  // setAviso sobre un componente que ya no existe.
  useEffect(
    () => () => {
      animacionAviso.current?.stop();
    },
    []
  );

  const cargar = useCallback(async (): Promise<void> => {
    if (!id) {
      setErrorCarga('No pudimos identificar el producto.');
      setCargando(false);
      return;
    }

    setCargando(true);
    // Cada carga arranca sin selección: si el producto cambió al navegar (o el
    // usuario vuelve desde el carrito), no se arrastra la cantidad ni la
    // cafetería que había quedado de la vista anterior.
    setOfertaElegida(null);
    setCantidad(1);
    setSeguimientos([]);
    setErrorSeguimiento(null);
    try {
      const campusSeleccionado = await leerCampusSeleccionado();
      setCampus(campusSeleccionado);

      if (!campusSeleccionado) {
        setProducto(null);
        setErrorCarga(null);
        setCargando(false);
        return;
      }

      const [detalle, listaCategorias, listaSeguimientos] = await Promise.all([
        obtenerProducto(id, campusSeleccionado.id),
        listarCategorias(),
        // Un fallo del listado no puede impedir ver el producto: en ese caso
        // los botones arrancan en "Seguir" y se corrigen al volver a cargar.
        listarSeguimientos().catch(() => [] as Seguimiento[]),
      ]);

      setProducto(detalle);
      setCategorias(listaCategorias);
      setSeguimientos(listaSeguimientos);
      setErrorCarga(null);
    } catch (error) {
      const apiError = toApiError(error as AxiosError<ApiProblem>);
      setProducto(null);
      setErrorCarga(apiError.message);
    } finally {
      setCargando(false);
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void cargar();
    }, [cargar])
  );

  // INT4-31: las cafeterías se comparan por precio, así que la lista va de menor
  // a mayor y las agotadas quedan en su lugar en la escalera, no al final. Se
  // ordena sobre una copia: `producto.offers` es la respuesta del servicio y no
  // debe reordenarse en el sitio.
  const ofertas = useMemo(() => ordenarOfertasPorPrecio(producto?.offers ?? []), [producto]);
  const disponibles = ofertas.filter((oferta) => !estaAgotada(oferta));
  const elegida = ofertas.find((oferta) => oferta.ofertaId === ofertaElegida) ?? null;

  // Oferta con la que se está trabajando: la elegida si sigue disponible, o la
  // más barata disponible mientras el usuario no elija. Así el stepper y el total
  // funcionan desde el inicio sobre la oferta que se ve destacada arriba.
  const activa = estaAgotada(elegida) ? (disponibles[0] ?? null) : elegida;

  // Solo cuentan los seguimientos puntuales: uno general (sin cafetería) no
  // debe hacer que el botón de una cafetería concreta diga "Siguiendo".
  const seguimientosPorCafeteria = useMemo(() => {
    const porCafeteria = new Map<string, Seguimiento>();
    for (const seguimiento of seguimientos) {
      if (seguimiento.cafeteriaId !== null) {
        porCafeteria.set(seguimiento.cafeteriaId, seguimiento);
      }
    }
    return porCafeteria;
  }, [seguimientos]);

  const nombreCategoria = categorias.find((c) => c.id === producto?.categoriaId)?.nombre;

  function elegirOferta(oferta: Oferta): void {
    if (estaAgotada(oferta)) return;
    setOfertaElegida(oferta.ofertaId);
    setCantidad(1);
  }

  // Seguir/dejar de seguir es idempotente desde la vista: mientras la petición
  // está en curso el botón se desactiva, y el estado local cambia solo si el
  // backend confirmó la alta o la baja.
  const alternarSeguimiento = async (oferta: Oferta): Promise<void> => {
    if (!producto || seguimientoPendiente !== null) return;

    const existente = seguimientosPorCafeteria.get(oferta.cafeteriaId) ?? null;
    setErrorSeguimiento(null);
    setSeguimientoPendiente(oferta.cafeteriaId);
    try {
      if (existente) {
        await eliminarSeguimiento(existente.id);
        setSeguimientos((previos) => previos.filter((s) => s.id !== existente.id));
      } else {
        const creado = await crearSeguimiento(producto.id, oferta.cafeteriaId);
        // El contrato devuelve la cafetería enviada; se fija igual para que el
        // botón refleje el alta aunque el gateway responda con otro shape.
        setSeguimientos((previos) => [
          ...previos.filter((s) => s.id !== creado.id),
          { ...creado, cafeteriaId: oferta.cafeteriaId },
        ]);
      }
    } catch (error) {
      const apiError = toApiError(error as AxiosError<ApiProblem>);
      setErrorSeguimiento(apiError.message);
    } finally {
      setSeguimientoPendiente(null);
    }
  };

  const total = activa ? activa.precio * cantidad : 0;

  // El stock que trae la oferta es el total del catálogo. Lo que el usuario ya
  // tiene en el carrito hay que restarlo, porque el carrito no reserva nada: sin
  // esto la pantalla muestra siempre el stock entero y deja agregar el mismo café
  // cuantas veces se quiera.
  const enCarrito = activa ? cantidadDe(activa.ofertaId) : 0;
  const restante = activa ? Math.max(activa.stock - enCarrito, 0) : 0;

  const puedeSumar = Boolean(activa && cantidad < restante);

  function cambiarCantidad(delta: number): void {
    if (!activa) return;
    const siguiente = cantidad + delta;
    if (siguiente < 1 || siguiente > restante) return;
    setCantidad(siguiente);
  }

  let contenido;

  if (cargando) {
    // INT4-108: silueta del detalle y de la lista de cafeterías (una oferta
    // por cafetería). Mientras el producto viaja desde el gateway no queda la
    // pantalla vacía ni un spinner centrado.
    contenido = (
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        testID="producto-esqueleto"
      >
        <EsqueletoPulso style={styles.esqueletoDetalle}>
          <View style={styles.categoriaFila}>
            <Esqueleto
              ancho={76}
              alto={tokens.tipografia.tamano.etiqueta + tokens.espaciado.sm}
              radio={tokens.radios.sm}
            />
          </View>

          <View style={styles.header}>
            <Esqueleto
              ancho="65%"
              alto={tokens.tipografia.tamano.encabezado}
              radio={tokens.radios.xs}
            />
            <Esqueleto
              ancho="90%"
              alto={tokens.tipografia.tamano.detalle}
              radio={tokens.radios.xs}
              style={styles.esqueletoLinea}
            />
          </View>

          {/* Esta es la lista de cafeterías de retiro: cada fila representa
              una oferta con su precio. */}
          <View style={styles.seccion} testID="producto-esqueleto-cafeterias">
            <Esqueleto ancho="70%" alto={tokens.tipografia.tamano.boton} radio={tokens.radios.xs} />
            <View style={styles.ofertasLista}>
              {[0, 1, 2].map((indice) => (
                <View key={indice} style={styles.ofertaCard}>
                  <View style={styles.ofertaInfo}>
                    <Esqueleto
                      ancho="55%"
                      alto={tokens.tipografia.tamano.cuerpoMedio}
                      radio={tokens.radios.xs}
                    />
                    <Esqueleto
                      ancho="80%"
                      alto={tokens.tipografia.tamano.detalle}
                      radio={tokens.radios.xs}
                      style={styles.esqueletoLinea}
                    />
                    <Esqueleto
                      ancho="40%"
                      alto={tokens.tipografia.tamano.detalle}
                      radio={tokens.radios.xs}
                      style={styles.esqueletoLinea}
                    />
                  </View>
                  <Esqueleto
                    ancho={56}
                    alto={tokens.tipografia.tamano.boton}
                    radio={tokens.radios.xs}
                  />
                </View>
              ))}
            </View>
          </View>
        </EsqueletoPulso>
      </ScrollView>
    );
  } else if (errorCarga !== null) {
    contenido = (
      <View style={styles.tarjetaAviso} testID="producto-detalle-error">
        <Text style={styles.avisoIcono}>☕</Text>
        <Text style={styles.avisoTitulo}>No pudimos cargar el producto</Text>
        <Text style={styles.avisoTexto}>{errorCarga}</Text>
        <Presionable
          style={styles.btnPrimario}
          onPress={() => void cargar()}
          testID="producto-detalle-reintentar"
        >
          <Text style={styles.btnPrimarioTexto}>Reintentar</Text>
        </Presionable>
      </View>
    );
  } else if (!campus) {
    // Solo llega acá si no hubo error: el aviso de sede va después del error
    // para que una falla real no se disfraca de "todavía no elegiste campus".
    contenido = (
      <View style={styles.tarjetaAviso} testID="producto-detalle-sin-campus">
        <Text style={styles.avisoIcono}>📍</Text>
        <Text style={styles.avisoTitulo}>Elige tu sede primero</Text>
        <Text style={styles.avisoTexto}>
          Para ver el precio y el stock de este producto necesitamos saber en qué campus estás.
        </Text>
        <Presionable
          style={styles.btnPrimario}
          onPress={() => router.push('/(cliente)/campus')}
          testID="producto-detalle-ir-campus"
        >
          <Text style={styles.btnPrimarioTexto}>Ir a seleccionar sede</Text>
        </Presionable>
      </View>
    );
  } else if (ofertas.length === 0) {
    contenido = (
      <View style={styles.tarjetaAviso} testID="producto-detalle-sin-ofertas">
        <Text style={styles.avisoIcono}>🍽️</Text>
        <Text style={styles.avisoTitulo}>Sin ofertas en este campus</Text>
        <Text style={styles.avisoTexto}>
          Este producto todavía no tiene precio ni stock disponible en {campus.nombre}.
        </Text>
        <Presionable
          style={styles.btnSecundario}
          onPress={() => router.push('/(cliente)')}
          testID="producto-detalle-volver-catalogo"
        >
          <Text style={styles.btnSecundarioTexto}>Volver al catálogo</Text>
        </Presionable>
      </View>
    );
  } else {
    contenido = (
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        testID="producto-detalle-scroll"
      >
        <View style={styles.categoriaFila}>
          {nombreCategoria ? (
            <View style={styles.categoriaPill}>
              <Text style={styles.categoriaPillTexto}>{nombreCategoria}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.header}>
          <Text style={styles.titulo}>{producto?.nombre}</Text>
          <Text style={styles.descripcion}>{producto?.descripcion}</Text>
        </View>

        <View style={styles.seccion}>
          <Text style={styles.seccionTitulo}>Selecciona la cafetería de retiro</Text>
          <View style={styles.ofertasLista}>
            {ofertas.map((oferta) => {
              const agotada = estaAgotada(oferta);
              const seleccionadaActual = activa?.ofertaId === oferta.ofertaId;
              const disponible = Math.max(oferta.stock - cantidadDe(oferta.ofertaId), 0);
              const siguiendo = agotada && seguimientosPorCafeteria.has(oferta.cafeteriaId);

              return (
                <Presionable
                  key={oferta.ofertaId}
                  style={[
                    styles.ofertaCard,
                    seleccionadaActual && styles.ofertaCardActiva,
                    agotada && styles.ofertaCardAgotada,
                  ]}
                  onPress={() => elegirOferta(oferta)}
                  disabled={agotada}
                  testID={`producto-detalle-oferta-${oferta.ofertaId}`}
                >
                  <View style={styles.ofertaInfo}>
                    <Text style={styles.ofertaNombre}>{oferta.cafeteriaNombre}</Text>
                    {campus.direccion ? (
                      <Text style={styles.ofertaUbicacion}>📍 {campus.direccion}</Text>
                    ) : null}
                    <Text
                      style={[
                        styles.ofertaEstado,
                        agotada ? styles.ofertaEstadoAgotada : styles.ofertaEstadoDisponible,
                      ]}
                    >
                      {/* Agotada es que no hay stock en el catálogo; sin stock
                          restante pero con stock es que el usuario ya lo tiene
                          todo en el carrito, que es otra cosa. */}
                      {agotada
                        ? '🔴 Agotado'
                        : disponible > 0
                          ? `🟢 En stock · ${disponible} disp.`
                          : `📦 ${oferta.stock} en tu carrito`}
                    </Text>
                    {/* INT4-53: avisar cuando esta cafetería vuelva a tener stock.
                        El alta es puntual: viaja su cafeteriaId, no la general. */}
                    {agotada ? (
                      <Presionable
                        style={[
                          styles.botonSeguir,
                          siguiendo ? styles.botonSiguiendo : null,
                          seguimientoPendiente === oferta.cafeteriaId
                            ? styles.botonSeguirPendiente
                            : null,
                        ]}
                        onPress={() => void alternarSeguimiento(oferta)}
                        disabled={seguimientoPendiente !== null}
                        testID={`producto-detalle-seguir-${oferta.ofertaId}`}
                        accessibilityLabel={
                          siguiendo
                            ? `Dejar de seguir ${oferta.cafeteriaNombre}`
                            : `Seguir ${oferta.cafeteriaNombre}`
                        }
                      >
                        <Text
                          style={[styles.botonSeguirTexto, siguiendo && styles.botonSiguiendoTexto]}
                        >
                          {siguiendo ? 'Siguiendo' : 'Seguir'}
                        </Text>
                      </Presionable>
                    ) : null}
                  </View>
                  <Text style={styles.ofertaPrecio}>{formatearPrecio(oferta.precio)}</Text>
                </Presionable>
              );
            })}
          </View>
          {errorSeguimiento ? (
            <Text style={styles.errorSeguir} testID="producto-detalle-seguir-error">
              {errorSeguimiento}
            </Text>
          ) : null}
        </View>

        {activa ? (
          <View style={styles.cantidadWrapper} testID="producto-detalle-cantidad">
            <Text style={styles.cantidadLabel}>Cantidad:</Text>
            <View style={styles.stepper}>
              <Presionable
                style={styles.stepperBoton}
                onPress={() => cambiarCantidad(-1)}
                disabled={!activa || cantidad <= 1}
                testID="producto-detalle-menos"
              >
                <Text style={styles.stepperBotonTexto}>−</Text>
              </Presionable>
              <Text style={styles.stepperValor}>{cantidad}</Text>
              <Presionable
                style={[styles.stepperBoton, !puedeSumar && styles.stepperBotonApagado]}
                onPress={() => cambiarCantidad(1)}
                disabled={!puedeSumar}
                testID="producto-detalle-mas"
              >
                <Text style={styles.stepperBotonTexto}>+</Text>
              </Presionable>
              <Presionable
                style={styles.trashBtn}
                onPress={() => {
                  setCantidad(1);
                  if (activa) {
                    quitar(activa.ofertaId);
                  }
                }}
                testID="producto-detalle-basurero"
                accessibilityLabel={`Eliminar ${producto?.nombre} del carrito`}
              >
                <Text style={styles.trashBtnText}>🗑️</Text>
              </Presionable>
            </View>
          </View>
        ) : null}
      </ScrollView>
    );
  }

  const agregarAlCarrito = () => {
    if (!activa || !producto || restante < 1) return;
    agregarItem(
      {
        ofertaId: activa.ofertaId,
        productoId: producto.id,
        productoNombre: producto.nombre,
        precioUnitario: activa.precio,
        cafeteriaId: activa.cafeteriaId,
        cafeteriaNombre: activa.cafeteriaNombre,
        stock: activa.stock,
      },
      cantidad
    );
    mostrarAviso(`Agregado al carrito · ${cantidad} × ${producto.nombre}`);
  };

  // Atajo al carrito desde el detalle: apenas hay algo agregado aparece en la
  // barra superior, así no hay que volver al menú para revisar la compra.
  const irAlCarrito = (): void => {
    router.push('/(cliente)/carrito');
  };

  // Sin stock restante el botón se apaga en vez de truncar en silencio: antes,
  // pedir una unidad más de las que quedaban entraba menos de lo pedido y el
  // aviso decía una cantidad que no era la que se agregó.
  const sinStockRestante = Boolean(activa) && restante < 1;
  const botonAgregarDisabled = !activa || sinStockRestante;

  return (
    <SafeAreaView style={styles.pantalla} edges={['top', 'bottom']}>
      <View style={styles.barraSuperior}>
        <Presionable
          style={styles.botonVolver}
          onPress={() => router.back()}
          testID="producto-detalle-volver"
        >
          <Text style={styles.botonVolverTexto}>← Volver al menú</Text>
        </Presionable>

        {unidades > 0 ? (
          <Presionable
            style={styles.botonCarrito}
            onPress={irAlCarrito}
            testID="producto-detalle-ir-carrito"
            accessibilityLabel={`Ver carrito, ${unidades} ${unidades === 1 ? 'producto' : 'productos'}`}
          >
            <Text style={styles.botonCarritoTexto}>🛒 Ver carrito ({unidades})</Text>
          </Presionable>
        ) : null}
      </View>

      <View style={styles.cuerpo}>{contenido}</View>

      {/* El aviso de "agregado al carrito" flota sobre el pie y no lo tapa: el
          botón queda al alcance para sumar otra unidad sin esperar a que se
          vaya. pointerEvents="none" para que nunca se coma un toque. */}
      {aviso !== null ? (
        <Animated.View
          style={[styles.avisoAgregado, { opacity: opacidadAviso }]}
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          testID="producto-detalle-aviso"
        >
          <Text style={styles.avisoAgregadoIcono}>✅</Text>
          <Text style={styles.avisoAgregadoTexto}>{aviso}</Text>
        </Animated.View>
      ) : null}

      {/* El pie acompaña al detalle: si el producto se cargó, el botón siempre
          está, deshabilitado y diciendo "Agotado" cuando no hay nada comprable. */}
      {!cargando && campus !== null && errorCarga === null && ofertas.length > 0 ? (
        <View style={styles.footer}>
          <Presionable
            style={[styles.btnAgregar, botonAgregarDisabled && styles.btnAgregarDeshabilitado]}
            onPress={agregarAlCarrito}
            disabled={botonAgregarDisabled}
            testID="producto-detalle-agregar"
          >
            <Text style={styles.btnAgregarTexto}>
              {!activa
                ? 'Agotado en este punto'
                : sinStockRestante
                  ? `Ya tienes todo el stock · ${activa.stock} en el carrito`
                  : `Agregar ${cantidad} al carrito · ${formatearPrecio(total)}`}
            </Text>
          </Presionable>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  pantalla: {
    flex: 1,
    backgroundColor: '#FAF7F2',
  },
  barraSuperior: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  botonVolver: {
    flexShrink: 1,
    paddingVertical: 6,
  },
  botonVolverTexto: {
    color: '#0052CC',
    fontSize: 14,
    fontWeight: '700',
  },
  botonCarrito: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginLeft: 8,
  },
  botonCarritoTexto: {
    color: '#0052CC',
    fontSize: 12,
    fontWeight: '800',
  },
  cuerpo: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 20,
    gap: 16,
  },
  // Silueta del detalle mientras carga (INT4-108). El gap repite el del
  // scrollContent real para que el contenido no salte al aparecer.
  esqueletoDetalle: {
    gap: tokens.espaciado.xxxl,
  },
  esqueletoLinea: {
    marginTop: tokens.espaciado.xxs,
  },
  categoriaFila: {
    flexDirection: 'row',
  },
  categoriaPill: {
    backgroundColor: '#FEF3C7',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  categoriaPillTexto: {
    color: '#92400E',
    fontSize: 11,
    fontWeight: '800',
  },
  header: {
    gap: 2,
  },
  titulo: {
    fontSize: 22,
    fontWeight: '800',
    color: '#1D2433',
  },
  descripcion: {
    fontSize: 13,
    color: '#6B7280',
    lineHeight: 19,
  },
  seccion: {
    gap: 4,
  },
  seccionTitulo: {
    fontSize: 15,
    fontWeight: '800',
    color: '#1D2433',
  },
  ofertasLista: {
    gap: 8,
    marginTop: 6,
  },
  ofertaCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#EFE9DE',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 12,
  },
  ofertaCardActiva: {
    borderColor: '#0052CC',
    backgroundColor: '#F0F7FF',
  },
  ofertaCardAgotada: {
    // Menos opacidad que antes: ahora la tarjeta tiene una acción (Seguir) y
    // tiene que seguir siendo legible.
    opacity: 0.75,
  },
  ofertaInfo: {
    flex: 1,
    gap: 2,
  },
  ofertaNombre: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1D2433',
  },
  ofertaUbicacion: {
    fontSize: 12,
    color: '#6B7280',
  },
  ofertaEstado: {
    fontSize: 12,
    fontWeight: '700',
  },
  ofertaEstadoDisponible: {
    color: '#15803D',
  },
  ofertaEstadoAgotada: {
    color: '#B42318',
  },
  ofertaPrecio: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0052CC',
  },
  botonSeguir: {
    alignSelf: 'flex-start',
    marginTop: 4,
    backgroundColor: '#EEF4FF',
    borderWidth: 1,
    borderColor: '#0052CC',
    borderRadius: 8,
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  botonSiguiendo: {
    backgroundColor: '#0052CC',
  },
  botonSeguirPendiente: {
    opacity: 0.6,
  },
  botonSeguirTexto: {
    color: '#0052CC',
    fontSize: 12,
    fontWeight: '700',
  },
  botonSiguiendoTexto: {
    color: '#FFFFFF',
  },
  errorSeguir: {
    color: '#B42318',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 6,
  },
  cantidadWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFE9DE',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  cantidadLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1D2433',
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  stepperBoton: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#EFE9DE',
    backgroundColor: '#FAF7F2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperBotonApagado: {
    opacity: 0.4,
  },
  stepperBotonTexto: {
    fontSize: 16,
    fontWeight: '800',
    color: '#1D2433',
  },
  stepperValor: {
    fontSize: 16,
    fontWeight: '800',
    color: '#1D2433',
    minWidth: 20,
    textAlign: 'center',
  },
  trashBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#EFE9DE',
    backgroundColor: '#FAF7F2',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
  trashBtnText: {
    fontSize: 14,
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderTopColor: '#EFE9DE',
    backgroundColor: '#FAF7F2',
  },
  // Tinta oscura sobre el fondo crema, al revés que las tarjetas claras del
  // resto de la pantalla, para que se lea como algo flotando y no como parte
  // del contenido. elevation solo aplica en Android: es la sombra de Material.
  avisoAgregado: {
    position: 'absolute',
    left: 16,
    right: 16,
    // Por encima del pie, cuyo alto lo determinan styles.footer y
    // styles.btnAgregar. Si se toca uno de los dos, hay que ajustar este número.
    bottom: 88,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#1D2433',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    elevation: 3,
  },
  avisoAgregadoIcono: {
    fontSize: 15,
  },
  avisoAgregadoTexto: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  btnAgregar: {
    backgroundColor: '#0052CC',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  btnAgregarDeshabilitado: {
    backgroundColor: '#9AA4B2',
  },
  btnAgregarTexto: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },

  tarjetaAviso: {
    marginHorizontal: 16,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFE9DE',
    borderRadius: 18,
    padding: 22,
    alignItems: 'center',
    gap: 8,
  },
  avisoIcono: {
    fontSize: 30,
  },
  avisoTitulo: {
    fontSize: 15,
    fontWeight: '800',
    color: '#1D2433',
  },
  avisoTexto: {
    fontSize: 13,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 19,
  },
  btnPrimario: {
    marginTop: 8,
    backgroundColor: '#0052CC',
    paddingVertical: 11,
    paddingHorizontal: 26,
    borderRadius: 12,
  },
  btnPrimarioTexto: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  btnSecundario: {
    marginTop: 8,
    borderWidth: 1.5,
    borderColor: '#0052CC',
    paddingVertical: 11,
    paddingHorizontal: 26,
    borderRadius: 12,
  },
  btnSecundarioTexto: {
    color: '#0052CC',
    fontSize: 14,
    fontWeight: '700',
  },
});
