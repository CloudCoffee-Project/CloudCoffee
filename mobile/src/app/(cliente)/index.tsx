// src/app/(cliente)/index.tsx
//
// Catálogo del cliente (INT4-28 categorías y productos, INT4-29 búsqueda,
// INT4-31 comparación de precios).
// Lista los productos de la sede activa: las pills de categoría filtran, la
// barra de búsqueda toleran errores de tipeo sobre esos mismos datos, y las
// cafeterías de cada producto salen de menor a mayor precio.
//
// Los datos salen de services/catalog.ts, contra el gateway: categorías
// GET /v1/catalog/categorias y productos GET /v1/catalog/productos del campus
// seleccionado. INT4-25 conectó esta pantalla al catalog-service: antes leía el
// snapshot local de src/datos-locales a través de services/catalogoLocal.ts,
// que tiene las mismas firmas, así que el swap fue cambiar el import.
//
// Si el gateway responde con problem+json (o sin sesión, que estas rutas
// exigen), la pantalla muestra el error normalizado con botón de reintento —
// nunca una lista hardcodeada.
//
// Los tipos vienen de src/types/domain.ts. El precio y el stock se leen de las
// Ofertas del producto: Producto no tiene precio propio. Se listan todas, una
// por cafetería del campus, porque el modelo es Campus 1:N Cafeteria y cada
// punto de retiro cobra su propio precio. Tocar la tarjeta abre el detalle
// (INT4-30), donde se elige en cuál retirar y cuántas unidades.
//
// INT4-31: las ofertas de cada tarjeta se ordenan de menor a mayor precio con el
// mismo criterio que el detalle, para que comparar no cambie de significado
// según la pantalla.
//
// Diseño: identidad visual del rol cliente (fondo crema, azul de acción,
// acentos amarillos y bordes cálidos) replicada del mockup web. Todos los
// colores y medidas salen de src/theme/tokens.ts (INT4-107).

import { useCallback, useMemo, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Presionable } from '../../components/Presionable';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AxiosError } from 'axios';

// De donde vienen los datos: del gateway, a traves de services/catalog.ts. La
// pantalla no sabe si al otro lado hay un backend o un snapshot: pide las mismas
// funciones que pedia antes del swap (INT4-25).
import {
  leerCampusSeleccionado,
  listarCategorias,
  listarProductos,
  ordenarOfertasPorPrecio,
} from '../../services/catalog';
import { ApiProblem, toApiError } from '../../services/httpClient';
import { useCarrito } from '../../context/CarritoContext';
import { EstadoLista } from '../../components/EstadoLista';
import { Esqueleto, EsqueletoPulso } from '../../components/Esqueleto';
import { tokens } from '../../theme/tokens';
import type { Campus, Categoria, Oferta, Producto } from '../../types/domain';

// Filtro de "todas las categorías". No es un id del catálogo: es el valor del
// estado local que significa "sin filtro", por eso vive acá y no en domain.ts.
const TODAS_CATEGORIAS = 'todos';

// Anchos y alto de los chips de la silueta de categorías (INT4-108). Son
// medidas de layout de esta pantalla, no contenido real: solo le dan al
// esqueleto el ritmo de la fila de pills que va a aparecer.
const ANCHOS_CHIPS_ESQUELETO = [72, 92, 64, 84, 76];
const ALTO_CHIP_ESQUELETO = 34;

// Distancia de Levenshtein entre dos cadenas, para tolerar errores de tipeo en
// la búsqueda. Se usa sobre los datos reales que devuelve el servicio, nunca
// sobre una lista local.
const levenshteinDistance = (a: string, b: string): number => {
  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  return matrix[b.length][a.length];
};

// Coincidencia tolerante: primero por substring y después palabra por palabra
// con distancia de Levenshtein acotada según el largo de la palabra buscada.
function coincideConBusqueda(producto: Producto, query: string): boolean {
  const nombre = producto.nombre.toLowerCase();
  const descripcion = producto.descripcion.toLowerCase();

  if (nombre.includes(query) || descripcion.includes(query)) {
    return true;
  }

  const palabrasQuery = query.split(' ');
  const palabrasTexto = `${nombre} ${descripcion}`.split(' ');

  return palabrasQuery.some((pQuery) =>
    palabrasTexto.some((pTexto) => {
      if (Math.abs(pQuery.length - pTexto.length) > 2) return false;
      const maxDist = pQuery.length > 4 ? 2 : 1;
      return levenshteinDistance(pQuery, pTexto) <= maxDist;
    })
  );
}

function formatearPrecio(precio: number): string {
  return `$${precio.toLocaleString('es-CL')}`;
}

// El ícono del mockup se elegía por nombre de categoría en español. Las
// categorías reales llegan con id opaco, así que se usa un ícono neutro en vez
// de inventar un mapeo que rompería con ids desconocidos.
//
// Se descuenta lo que el usuario ya tiene en el carrito para que el número sea
// el mismo que muestra el detalle del producto: el catálogo no reserva stock,
// así que si acá se mostrara el total, la misma oferta aparecería con dos
// números distintos según la pantalla.
function formatearDisponibilidad(oferta: Oferta, enCarrito: number): string {
  if (!oferta.disponible || oferta.stock <= 0) {
    return 'Agotado';
  }
  const restante = Math.max(oferta.stock - enCarrito, 0);
  if (restante === 0) {
    return `${oferta.stock} en tu carrito`;
  }
  return `${restante} disp.`;
}

export default function CatalogoProductosScreen() {
  const router = useRouter();
  const { cantidadDe, unidades } = useCarrito();
  const [categorias, setCategorias] = useState<Categoria[] | null>(null);
  const [productos, setProductos] = useState<Producto[] | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [campus, setCampus] = useState<Campus | null>(null);
  const [categoriaId, setCategoriaId] = useState<string>(TODAS_CATEGORIAS);
  const [busqueda, setBusqueda] = useState('');

  const cargar = useCallback(async (): Promise<void> => {
    try {
      const campusSeleccionado = await leerCampusSeleccionado();
      setCampus(campusSeleccionado);

      // INT4-110: al elegir campus por primera vez la lista venía vacía (el
      // estado "Elige tu campus"). Mientras llegan los productos mostramos el
      // esqueleto, no un "Catálogo vacío" transitorio.
      if (campusSeleccionado) {
        setProductos((previos) => (previos !== null && previos.length === 0 ? null : previos));
      }

      const listaCategorias = await listarCategorias();
      setCategorias(listaCategorias);
      setErrorCarga(null);

      if (campusSeleccionado) {
        const listaProductos = await listarProductos(
          campusSeleccionado.id,
          categoriaId === TODAS_CATEGORIAS ? undefined : categoriaId
        );
        setProductos(listaProductos);
      } else {
        setProductos([]);
      }
    } catch (error) {
      const apiError = toApiError(error as AxiosError<ApiProblem>);
      setCategorias(null);
      setProductos(null);
      setErrorCarga(apiError.message);
    }
  }, [categoriaId]);

  useFocusEffect(
    useCallback(() => {
      void cargar();
    }, [cargar])
  );

  // La búsqueda es local sobre los datos ya traídos del servicio: no cambia la
  // petición, solo acota lo que se muestra.
  const productosVisibles = useMemo(() => {
    const query = busqueda.trim().toLowerCase();
    if (!productos || query.length === 0) {
      return productos;
    }
    return productos.filter((producto) => coincideConBusqueda(producto, query));
  }, [productos, busqueda]);

  // INT4-31: las cafeterías de cada tarjeta se ordenan de menor a mayor precio
  // con el mismo criterio que el detalle. Se resuelve una vez por cambio de
  // búsqueda, en vez de ordenar dentro de renderItem, que se volvería a ejecutar
  // en cada render de la lista (por ejemplo, al escribir en el buscador).
  const productosOrdenados = useMemo(() => {
    if (!productosVisibles) {
      return productosVisibles;
    }
    return productosVisibles.map((producto) => ({
      ...producto,
      offers: ordenarOfertasPorPrecio(producto.offers ?? []),
    }));
  }, [productosVisibles]);

  // INT4-110: la lista vacía siempre ofrece una salida. Si la búsqueda no
  // encontró nada, se limpia; si falta campus, se elige; si la categoría está
  // vacía, se vuelve a TODOS; y si el campus no tiene productos, se recarga.
  const vacio = (() => {
    if (busqueda.trim().length > 0) {
      return {
        icono: '🔍',
        titulo: 'Sin resultados',
        mensaje: 'No encontramos productos que coincidan con tu búsqueda.',
        accion: {
          etiqueta: 'Limpiar búsqueda',
          onPress: () => setBusqueda(''),
          testID: 'catalogo-vacio-accion',
        },
      };
    }
    if (campus === null) {
      return {
        icono: '📍',
        titulo: 'Elige tu campus',
        mensaje: 'Necesitas elegir un campus para ver los productos disponibles.',
        accion: {
          etiqueta: 'Elegir campus',
          onPress: () => router.push('/(cliente)/campus'),
          testID: 'catalogo-vacio-accion',
        },
      };
    }
    if (categoriaId !== TODAS_CATEGORIAS) {
      return {
        icono: '☕',
        titulo: 'Sin productos en esta categoría',
        mensaje: 'Prueba con otra categoría o vuelve a ver todo el catálogo.',
        accion: {
          etiqueta: 'Ver todas',
          onPress: () => setCategoriaId(TODAS_CATEGORIAS),
          testID: 'catalogo-vacio-accion',
        },
      };
    }
    return {
      icono: '☕',
      titulo: 'Catálogo vacío',
      mensaje:
        'Todavía no hay productos disponibles en este campus. Inténtalo de nuevo en un momento.',
      accion: {
        etiqueta: 'Actualizar',
        onPress: () => void cargar(),
        testID: 'catalogo-vacio-accion',
      },
    };
  })();

  let contenido;

  if (errorCarga !== null) {
    contenido = (
      <EstadoLista
        variante="error"
        icono="☕"
        titulo="No pudimos cargar el catálogo"
        mensaje={errorCarga}
        accion={{
          etiqueta: 'Reintentar',
          onPress: () => void cargar(),
          testID: 'catalogo-reintentar',
        }}
        testID="catalogo-error"
        style={styles.tarjetaEstado}
      />
    );
  } else if (productos === null) {
    contenido = (
      // INT4-108: la silueta repite la tarjeta real (ícono, nombre,
      // descripción y las ofertas de cada cafetería) para que la lista no
      // aparezca de golpe cuando responde el catálogo.
      <ScrollView
        contentContainerStyle={styles.listaContent}
        showsVerticalScrollIndicator={false}
        testID="catalogo-esqueleto"
      >
        <EsqueletoPulso style={styles.esqueletoLista}>
          {[0, 1, 2].map((indice) => (
            <View key={indice} style={styles.productCard}>
              <View style={styles.productHeader}>
                <Esqueleto
                  ancho={tokens.tamanos.chipIcono}
                  alto={tokens.tamanos.chipIcono}
                  radio={tokens.radios.md}
                  fuerte
                />
                <View style={styles.productDetails}>
                  <Esqueleto
                    ancho="55%"
                    alto={tokens.tipografia.tamano.boton}
                    radio={tokens.radios.xs}
                  />
                  <Esqueleto
                    ancho="90%"
                    alto={tokens.tipografia.tamano.detalle}
                    radio={tokens.radios.xs}
                    style={styles.esqueletoLinea}
                  />
                </View>
              </View>

              <View style={styles.offerList}>
                {[0, 1].map((oferta) => (
                  <View key={oferta} style={styles.offerRow}>
                    <View style={styles.offerInfo}>
                      <Esqueleto
                        ancho="45%"
                        alto={tokens.tipografia.tamano.detalle}
                        radio={tokens.radios.xs}
                      />
                      <Esqueleto
                        ancho="30%"
                        alto={tokens.tipografia.tamano.cuerpo}
                        radio={tokens.radios.xs}
                        style={styles.esqueletoLinea}
                      />
                    </View>
                    <Esqueleto
                      ancho="22%"
                      alto={tokens.tipografia.tamano.detalle}
                      radio={tokens.radios.xs}
                    />
                  </View>
                ))}
              </View>
            </View>
          ))}
        </EsqueletoPulso>
      </ScrollView>
    );
  } else {
    contenido = (
      <FlatList
        data={productosOrdenados}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listaContent}
        showsVerticalScrollIndicator={false}
        testID="catalogo-lista"
        ListEmptyComponent={
          <EstadoLista
            icono={vacio.icono}
            titulo={vacio.titulo}
            mensaje={vacio.mensaje}
            accion={vacio.accion}
            testID="catalogo-vacio"
          />
        }
        renderItem={({ item }) => {
          const ofertas = item.offers ?? [];

          return (
            <Presionable
              style={styles.productCard}
              onPress={() =>
                router.push({ pathname: '/(cliente)/producto/[id]', params: { id: item.id } })
              }
              testID={`catalogo-producto-${item.id}`}
            >
              <View style={styles.productHeader}>
                <View style={styles.productIconContainer}>
                  <Text style={styles.productIconText}>🍴</Text>
                </View>
                <View style={styles.productDetails}>
                  <Text style={styles.productTitle}>{item.nombre}</Text>
                  <Text style={styles.productDescription}>{item.descripcion}</Text>
                </View>
              </View>

              <View style={styles.offerList}>
                {ofertas.length > 0 ? (
                  ofertas.map((oferta) => (
                    <View
                      key={oferta.ofertaId}
                      style={styles.offerRow}
                      testID={`catalogo-oferta-${oferta.ofertaId}`}
                    >
                      <View style={styles.offerInfo}>
                        <Text style={styles.offerCafeName}>{oferta.cafeteriaNombre}</Text>
                        <Text style={styles.offerPrecio}>{formatearPrecio(oferta.precio)}</Text>
                      </View>
                      <Text
                        style={[
                          styles.offerStock,
                          !oferta.disponible || oferta.stock - cantidadDe(oferta.ofertaId) <= 0
                            ? styles.offerStockAgotado
                            : styles.offerStockDisponible,
                        ]}
                      >
                        {formatearDisponibilidad(oferta, cantidadDe(oferta.ofertaId))}
                      </Text>
                    </View>
                  ))
                ) : (
                  <Text style={styles.noOfertas} testID={`catalogo-sin-oferta-${item.id}`}>
                    Sin ofertas disponibles en este campus.
                  </Text>
                )}
              </View>
            </Presionable>
          );
        }}
      />
    );
  }

  return (
    <SafeAreaView style={styles.pantalla} edges={['top', 'bottom']}>
      {/* Sede activa */}
      <View style={styles.topBar}>
        <View style={styles.campusBox}>
          <View style={styles.campusIconMini}>
            <Text style={styles.campusIconText}>📍</Text>
          </View>
          <View style={styles.campusTextInfo}>
            <Text style={styles.campusLabel}>CAMPUS ACTUAL</Text>
            <Text style={styles.campusName} numberOfLines={1}>
              {campus?.nombre ?? 'Sin campus seleccionado'}
            </Text>
            <Presionable
              onPress={() => router.push('/(cliente)/campus')}
              testID="catalogo-cambiar-campus"
            >
              <Text style={styles.campusLink}>Cambiar</Text>
            </Presionable>
          </View>
        </View>
      </View>

      {/* INT4-145: sin la barra inferior, el catálogo es el punto de partida
          del recorrido. "Ir al carrito" es la acción para avanzar (con las
          unidades ya elegidas) y "Mi Perfil" la puerta a Mis compras, Mis
          seguimientos y Notificaciones. Al ser la pantalla de entrada no tiene
          una anterior a la que volver. */}
      <View style={styles.accionesBarra} testID="catalogo-acciones">
        <Presionable
          style={styles.botonCarrito}
          onPress={() => router.push('/(cliente)/carrito')}
          testID="catalogo-ir-carrito"
        >
          <Text style={styles.botonCarritoTexto}>
            {`🛒 Ir al carrito${unidades > 0 ? ` (${unidades})` : ''}`}
          </Text>
        </Presionable>
        <Presionable
          style={styles.botonPerfil}
          onPress={() => router.push('/(cliente)/perfil')}
          testID="catalogo-ir-perfil"
        >
          <Text style={styles.botonPerfilTexto}>👤 Mi Perfil</Text>
        </Presionable>
      </View>

      {/* Buscador */}
      <View style={styles.searchContainer}>
        <TextInput
          style={styles.searchInput}
          placeholder="Buscar café, sándwich, snacks..."
          placeholderTextColor="#6B7280"
          value={busqueda}
          onChangeText={setBusqueda}
          autoCorrect={false}
          testID="catalogo-buscar"
        />
        {busqueda.length > 0 && (
          <Presionable
            style={styles.clearButton}
            onPress={() => setBusqueda('')}
            testID="catalogo-limpiar-busqueda"
          >
            <Text style={styles.clearButtonText}>✕</Text>
          </Presionable>
        )}
      </View>

      {/* Filtro por categorías */}
      {categorias === null && errorCarga === null ? (
        // INT4-108: mientras llegan las categorías se dibujan sus pills
        // vacías; el esqueleto de productos sigue visible debajo.
        <View style={styles.categoriesContainer}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.esqueletoChips}
            testID="catalogo-esqueleto-categorias"
          >
            <EsqueletoPulso style={styles.esqueletoFilaChips}>
              {ANCHOS_CHIPS_ESQUELETO.map((ancho, indice) => (
                <Esqueleto
                  key={indice}
                  ancho={ancho}
                  alto={ALTO_CHIP_ESQUELETO}
                  radio={tokens.radios.pildora}
                />
              ))}
            </EsqueletoPulso>
          </ScrollView>
        </View>
      ) : categorias !== null && categorias.length > 0 ? (
        <View style={styles.categoriesContainer}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Presionable
              style={[styles.chip, categoriaId === TODAS_CATEGORIAS && styles.chipActivo]}
              onPress={() => setCategoriaId(TODAS_CATEGORIAS)}
              testID="catalogo-chip-todos"
            >
              <Text
                style={[styles.chipText, categoriaId === TODAS_CATEGORIAS && styles.chipTextActivo]}
              >
                TODOS
              </Text>
            </Presionable>

            {categorias.map((cat) => (
              <Presionable
                key={cat.id}
                style={[styles.chip, categoriaId === cat.id && styles.chipActivo]}
                onPress={() => setCategoriaId(cat.id)}
                testID={`catalogo-chip-${cat.id}`}
              >
                <Text style={[styles.chipText, categoriaId === cat.id && styles.chipTextActivo]}>
                  {cat.nombre}
                </Text>
              </Presionable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.lista}>{contenido}</View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  pantalla: {
    flex: 1,
    backgroundColor: tokens.colores.fondo,
  },
  topBar: {
    margin: tokens.espaciado.xxxl,
    marginBottom: tokens.espaciado.lg,
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxxl,
    paddingHorizontal: tokens.espaciado.xxl,
    paddingVertical: tokens.espaciado.xl,
    ...tokens.sombras.sutil,
  },
  campusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaciado.lg,
  },
  campusIconMini: {
    width: tokens.tamanos.chipIcono,
    height: tokens.tamanos.chipIcono,
    backgroundColor: tokens.colores.amarilloFondo,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.amarilloBorde,
    borderRadius: tokens.radios.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  campusIconText: {
    fontSize: tokens.tipografia.tamano.subtitulo,
  },
  campusTextInfo: {
    flex: 1,
  },
  campusLabel: {
    fontSize: tokens.tipografia.tamano.pie,
    fontWeight: tokens.tipografia.peso.negrita,
    color: tokens.colores.textoNeutro,
    letterSpacing: tokens.tipografia.tracking.amplio,
  },
  campusName: {
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
    fontWeight: tokens.tipografia.peso.extranegrita,
    color: tokens.colores.azul,
  },
  campusLink: {
    fontSize: tokens.tipografia.tamano.detalle,
    fontWeight: tokens.tipografia.peso.negrita,
    color: tokens.colores.azul,
    textDecorationLine: 'underline',
  },
  accionesBarra: {
    flexDirection: 'row',
    marginHorizontal: tokens.espaciado.xxxl,
    marginBottom: tokens.espaciado.lg,
    gap: tokens.espaciado.md,
  },
  botonCarrito: {
    flex: 1,
    backgroundColor: tokens.colores.azul,
    borderRadius: tokens.radios.lg,
    paddingVertical: tokens.espaciado.xxl,
    alignItems: 'center',
  },
  botonCarritoTexto: {
    color: '#FFFFFF',
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  botonPerfil: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.lg,
    paddingVertical: tokens.espaciado.xxl,
    paddingHorizontal: tokens.espaciado.xl,
    alignItems: 'center',
  },
  botonPerfilTexto: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  searchContainer: {
    marginHorizontal: tokens.espaciado.xxxl,
    marginBottom: tokens.espaciado.lg,
  },
  searchInput: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xl,
    paddingHorizontal: tokens.espaciado.xxxl,
    paddingVertical: tokens.espaciado.xl,
    // Hueco del botón de limpiar la búsqueda (posición de layout, regla 3).
    paddingRight: tokens.espaciado['6xl'],
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
    color: tokens.colores.tintaCliente,
  },
  clearButton: {
    position: 'absolute',
    right: tokens.espaciado.xxl,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  clearButtonText: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.boton,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  categoriesContainer: {
    marginBottom: tokens.espaciado.lg,
  },
  // Silueta de la fila de chips mientras cargan las categorías (INT4-108).
  esqueletoChips: {
    paddingHorizontal: tokens.espaciado.xxxl,
  },
  esqueletoFilaChips: {
    flexDirection: 'row',
    gap: tokens.espaciado.md,
  },
  chip: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.pildora,
    paddingHorizontal: tokens.espaciado.xxxl,
    paddingVertical: tokens.espaciado.md,
    marginLeft: tokens.espaciado.xxxl,
  },
  chipActivo: {
    backgroundColor: tokens.colores.azul,
    borderColor: tokens.colores.azul,
  },
  chipText: {
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.semibold,
    color: tokens.colores.textoGris,
  },
  chipTextActivo: {
    color: tokens.colores.superficie,
  },
  lista: {
    flex: 1,
  },
  listaContent: {
    paddingHorizontal: tokens.espaciado.xxxl,
    paddingBottom: tokens.espaciado['3xl'],
    gap: tokens.espaciado.xxl,
  },
  // Silueta de las tarjetas de producto mientras carga la lista (INT4-108).
  esqueletoLista: {
    gap: tokens.espaciado.xxl,
  },
  esqueletoLinea: {
    marginTop: tokens.espaciado.xxs,
  },
  productCard: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxl,
    padding: tokens.espaciado.xxl,
    gap: tokens.espaciado.xl,
  },
  productHeader: {
    flexDirection: 'row',
    gap: tokens.espaciado.lg,
  },
  productIconContainer: {
    width: tokens.tamanos.chipIcono,
    height: tokens.tamanos.chipIcono,
    backgroundColor: tokens.colores.amarilloFondo,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.amarilloBorde,
    borderRadius: tokens.radios.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  productIconText: {
    fontSize: tokens.tipografia.tamano.subtitulo,
  },
  productDetails: {
    flex: 1,
  },
  productTitle: {
    fontSize: tokens.tipografia.tamano.boton,
    fontWeight: tokens.tipografia.peso.negrita,
    color: tokens.colores.azul,
  },
  productDescription: {
    fontSize: tokens.tipografia.tamano.detalle,
    color: tokens.colores.textoGris,
    lineHeight: tokens.tipografia.interlineado.normal,
    marginTop: tokens.espaciado.xxs,
  },
  offerList: {
    borderTopWidth: tokens.grosores.fino,
    borderTopColor: tokens.colores.bordeCalido,
    paddingTop: tokens.espaciado.lg,
    gap: tokens.espaciado.md,
  },
  offerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: tokens.colores.fondo,
    borderRadius: tokens.radios.md,
    paddingHorizontal: tokens.espaciado.xl,
    paddingVertical: tokens.espaciado.lg,
    gap: tokens.espaciado.lg,
  },
  offerInfo: {
    flex: 1,
  },
  offerCafeName: {
    fontSize: tokens.tipografia.tamano.detalle,
    fontWeight: tokens.tipografia.peso.negrita,
    color: tokens.colores.tintaCliente,
  },
  offerPrecio: {
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.extranegrita,
    color: tokens.colores.azul,
    marginTop: tokens.espaciado.xxs,
  },
  offerStock: {
    fontSize: tokens.tipografia.tamano.detalle,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  offerStockDisponible: {
    color: tokens.colores.disponible,
  },
  offerStockAgotado: {
    color: tokens.colores.agotado,
  },
  noOfertas: {
    fontSize: tokens.tipografia.tamano.detalle,
    color: tokens.colores.textoNeutro,
    textAlign: 'center',
  },
  // El estado de error vive fuera de la lista, así que conserva el margen
  // lateral de la pantalla. El vacío ya va dentro del contenido del FlatList.
  tarjetaEstado: {
    marginHorizontal: tokens.espaciado.xxxl,
  },
});
