// src/app/(cliente)/campus.tsx
//
// Selección de campus (INT4-27, reforzado en INT4-125). Es el paso obligatorio
// al entrar por primera vez: define la sede activa y, con ella, el catálogo y
// la cafetería contra la que se comparan precios y stock (RN-11/12). Nunca se
// asigna una sede automáticamente: Continuar queda deshabilitado hasta que el
// cliente toque una tarjeta.
//
// El listado sale de GET /v1/catalog/campus (services/catalog.ts). El backend
// todavía no implementa el controller: la pantalla consume el contrato real y
// muestra el error normalizado (toApiError) con botón de reintento, sin
// fallback a una lista hardcodeada.
//
// El tipo Campus viene de src/types/domain.ts y la persistencia de la
// selección vive en services/catalog.ts, que reutiliza la clave canónica
// CAMPUS_STORAGE_KEY de services/campus.ts. Esta pantalla no declara ni la
// clave ni el tipo: ambos tienen un solo lugar en el repo.
//
// Diseño: identidad visual del rol cliente (fondo #FAF7F2, azul #0052CC,
// acentos amarillos y bordes cálidos) replicada del mockup web.

import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Presionable } from '../../components/Presionable';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AxiosError } from 'axios';

import {
  guardarCampusSeleccionado,
  leerCampusSeleccionado,
  listarCampus,
} from '../../services/catalog';
import { useCarrito } from '../../context/CarritoContext';
import { ApiProblem, toApiError } from '../../services/httpClient';
import { Esqueleto, EsqueletoPulso } from '../../components/Esqueleto';
import { tokens } from '../../theme/tokens';
import type { Campus } from '../../types/domain';

export default function CampusScreen() {
  const router = useRouter();
  // El carrito no puede mezclar ofertas de campus distintos: el backend cotiza
  // contra una sola sede y responde OFERTA_NO_DISPONIBLE si se envían varias.
  // Por eso, al confirmar una sede distinta a la guardada, se vacía.
  const { vaciar } = useCarrito();
  // null = aún no se resolvió el listado; la selección previa vive aparte para
  // no pisar lo que el cliente ya había elegido.
  const [campus, setCampus] = useState<Campus[] | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [seleccionId, setSeleccionId] = useState<string | null>(null);
  const [tieneSeleccionPrevia, setTieneSeleccionPrevia] = useState(false);
  // Id de la sede guardada al abrir la pantalla. Sirve para distinguir "elegí la
  // misma sede" de "cambié de sede": solo en el segundo caso se vacía el carrito.
  const [campusPrevioId, setCampusPrevioId] = useState<string | null>(null);
  const [errorGuardado, setErrorGuardado] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async (): Promise<void> => {
    try {
      const guardada = await leerCampusSeleccionado();
      const lista = await listarCampus();
      setCampus(lista);
      setErrorCarga(null);
      setTieneSeleccionPrevia(guardada !== null);
      setCampusPrevioId(guardada?.id ?? null);
      // INT4-125: solo se conserva la sede que el cliente eligió antes y que
      // sigue en el catálogo. Si no hay elección previa (o la sede ya no
      // existe), no se inventa una: el cliente debe tocar una tarjeta.
      const idGuardado = guardada?.id;
      const sigueEnCatalogo = idGuardado !== undefined && lista.some((c) => c.id === idGuardado);
      setSeleccionId(sigueEnCatalogo ? idGuardado : null);
    } catch (error) {
      const apiError = toApiError(error as AxiosError<ApiProblem>);
      setCampus(null);
      setErrorCarga(apiError.message);
    }
  }, []);

  // El campus se relee al ganar foco: el cliente puede haber cambiado de sede
  // en el catálogo y esta pantalla debe reflejar el catálogo vigente.
  useFocusEffect(
    useCallback(() => {
      void cargar();
    }, [cargar])
  );

  const confirmar = async (): Promise<void> => {
    const elegido = campus?.find((c) => c.id === seleccionId);
    if (!elegido) {
      return;
    }

    try {
      setGuardando(true);
      setErrorGuardado(null);
      await guardarCampusSeleccionado(elegido);
      // Solo se vacía si de verdad cambió la sede: reseleccionar la misma no
      // debe borrar el carrito. Si el guardado falla no se toca nada.
      if (campusPrevioId !== null && campusPrevioId !== elegido.id) {
        vaciar();
      }
      router.replace('/(cliente)');
    } catch {
      setErrorGuardado('No se pudo guardar tu selección. Intenta nuevamente.');
    } finally {
      setGuardando(false);
    }
  };

  const volverAlCatalogo = (): void => {
    router.back();
  };

  let contenido;

  if (errorCarga !== null) {
    contenido = (
      <View style={styles.tarjetaError} testID="campus-error">
        <Text style={styles.errorIcono}>📍</Text>
        <Text style={styles.errorTitulo}>No pudimos cargar los campus</Text>
        <Text style={styles.errorMensaje}>{errorCarga}</Text>
        <Presionable
          style={styles.btnReintentar}
          onPress={() => void cargar()}
          testID="campus-reintentar"
        >
          <Text style={styles.btnReintentarTexto}>Reintentar</Text>
        </Presionable>
      </View>
    );
  } else if (campus === null) {
    contenido = (
      // INT4-108: la silueta de las tarjetas ocupa el lugar de la lista
      // mientras llega GET /v1/catalog/campus; no hay pantalla en blanco.
      <EsqueletoPulso style={styles.esqueletoLista} testID="campus-esqueleto">
        {[0, 1, 2].map((indice) => (
          <View key={indice} style={styles.card}>
            <Esqueleto
              ancho={tokens.tamanos.iconoTarjeta}
              alto={tokens.tamanos.iconoTarjeta}
              radio={tokens.radios.xl}
              fuerte
            />
            <View style={styles.esqueletoInfo}>
              <Esqueleto
                ancho="65%"
                alto={tokens.tipografia.tamano.destacado}
                radio={tokens.radios.xs}
              />
              <Esqueleto
                ancho="85%"
                alto={tokens.tipografia.tamano.detalle}
                radio={tokens.radios.xs}
              />
            </View>
            <Esqueleto
              ancho={tokens.tamanos.botonStepper}
              alto={tokens.tamanos.botonStepper}
              radio={tokens.radios.pildora}
            />
          </View>
        ))}
      </EsqueletoPulso>
    );
  } else if (campus.length === 0) {
    contenido = (
      <View style={styles.tarjetaVacio} testID="campus-vacio">
        <Text style={styles.vacioIcono}>🏛️</Text>
        <Text style={styles.vacioTitulo}>Todavía no hay campus</Text>
        <Text style={styles.vacioTexto}>
          Cuando el catálogo cargue las sedes de la universidad, aparecerán aquí para que elijas la
          tuya.
        </Text>
      </View>
    );
  } else {
    contenido = (
      <View style={styles.lista} testID="campus-lista">
        {campus.map((item) => {
          const seleccionado = item.id === seleccionId;

          return (
            <Presionable
              key={item.id}
              style={[styles.card, seleccionado && styles.cardSeleccionada]}
              onPress={() => setSeleccionId(item.id)}
              testID={`campus-card-${item.id}`}
            >
              {/* El mockup asigna un ícono por campus con ids fijos; el catálogo
                  real no trae ese dato, así que se usa uno neutro. */}
              <View style={styles.cardIcono}>
                <Text style={styles.cardIconoTexto}>🏛️</Text>
              </View>

              <View style={styles.cardInfo}>
                <Text style={styles.cardTitulo}>{item.nombre}</Text>
                {item.direccion.length > 0 && (
                  <Text style={styles.cardDireccion}>{item.direccion}</Text>
                )}
              </View>

              <View style={[styles.cardCheck, seleccionado && styles.cardCheckActivo]}>
                <Text style={[styles.cardCheckTexto, seleccionado && styles.cardCheckTextoActivo]}>
                  {seleccionado ? '✓' : '›'}
                </Text>
              </View>
            </Presionable>
          );
        })}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.pantalla} edges={['top', 'bottom']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        testID="campus-scroll"
      >
        {tieneSeleccionPrevia && (
          <Presionable style={styles.btnVolver} onPress={volverAlCatalogo} testID="campus-volver">
            <Text style={styles.btnVolverTexto}>← Volver al catálogo</Text>
          </Presionable>
        )}

        <View style={styles.header}>
          <Text style={styles.badge}>SELECCIÓN DE SEDE</Text>
          <Text style={styles.titulo}>¿En qué campus estás?</Text>
          <Text style={styles.subtitulo}>
            Elige tu sede actual para ver el stock y cafeterías disponibles en tiempo real.
          </Text>
        </View>

        {contenido}
      </ScrollView>

      {/* El mockup preselecciona una sede, pero INT4-125 exige una elección
          explícita: el botón permanece inactivo hasta que se toque una card. */}
      {campus !== null && campus.length > 0 && (
        <View style={styles.footer}>
          {errorGuardado !== null && (
            <Text style={styles.errorGuardado} testID="campus-error-guardado">
              {errorGuardado}
            </Text>
          )}
          <Presionable
            style={[
              styles.btnConfirmar,
              (!seleccionId || guardando) && styles.btnConfirmarInactivo,
            ]}
            disabled={!seleccionId || guardando}
            onPress={() => void confirmar()}
            testID="campus-confirmar"
          >
            {guardando ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.btnConfirmarTexto}>Continuar</Text>
            )}
          </Presionable>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  pantalla: {
    flex: 1,
    backgroundColor: '#FAF7F2',
  },
  scroll: {
    padding: 16,
    paddingBottom: 24,
    gap: 18,
  },
  btnVolver: {
    alignSelf: 'flex-start',
  },
  btnVolverTexto: {
    color: '#0052CC',
    fontSize: 14,
    fontWeight: '700',
  },
  header: {
    gap: 6,
  },
  badge: {
    alignSelf: 'flex-start',
    backgroundColor: '#FFF8DF',
    borderWidth: 1,
    borderColor: '#F3DC87',
    color: '#B28300',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  titulo: {
    fontSize: 22,
    fontWeight: '800',
    color: '#0052CC',
    lineHeight: 28,
  },
  subtitulo: {
    fontSize: 13,
    color: '#6B7280',
    lineHeight: 19,
  },
  lista: {
    gap: 12,
  },
  // Silueta de la lista mientras carga (INT4-108). Las tarjetas reutilizan
  // styles.card para que el esqueleto tenga el mismo alto y los mismos bordes
  // que el contenido real.
  esqueletoLista: {
    gap: tokens.espaciado.xl,
  },
  esqueletoInfo: {
    flex: 1,
    gap: tokens.espaciado.sm,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#EFE9DE',
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 15,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 12,
    elevation: 2,
  },
  cardSeleccionada: {
    borderColor: '#0052CC',
    backgroundColor: '#F2F7FE',
    shadowColor: '#0052CC',
    shadowOpacity: 0.12,
  },
  cardIcono: {
    width: 44,
    height: 44,
    backgroundColor: '#FFF8DF',
    borderWidth: 1,
    borderColor: '#F3DC87',
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cardIconoTexto: {
    fontSize: 21,
  },
  cardInfo: {
    flex: 1,
    gap: 2,
  },
  cardTitulo: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0052CC',
    lineHeight: 18,
  },
  cardDireccion: {
    fontSize: 12,
    color: '#6B7280',
    lineHeight: 16,
  },
  cardCheck: {
    width: 24,
    height: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cardCheckActivo: {
    backgroundColor: '#0052CC',
    borderRadius: 12,
  },
  cardCheckTexto: {
    fontSize: 18,
    fontWeight: '800',
    color: '#6B7280',
  },
  cardCheckTextoActivo: {
    color: '#FFFFFF',
    fontSize: 13,
  },
  footer: {
    padding: 16,
    paddingTop: 8,
    gap: 8,
    backgroundColor: '#FAF7F2',
    borderTopWidth: 1,
    borderTopColor: '#EFE9DE',
  },
  errorGuardado: {
    fontSize: 12,
    color: '#B42318',
    textAlign: 'center',
  },
  btnConfirmar: {
    backgroundColor: '#0052CC',
    paddingVertical: 15,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0052CC',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 3,
  },
  btnConfirmarInactivo: {
    backgroundColor: '#9DB8E0',
  },
  btnConfirmarTexto: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  tarjetaError: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFE9DE',
    borderRadius: 18,
    padding: 22,
    alignItems: 'center',
    gap: 8,
  },
  errorIcono: {
    fontSize: 30,
  },
  errorTitulo: {
    fontSize: 15,
    fontWeight: '800',
    color: '#1D2433',
  },
  errorMensaje: {
    fontSize: 13,
    color: '#6B7280',
    textAlign: 'center',
  },
  btnReintentar: {
    marginTop: 8,
    backgroundColor: '#0052CC',
    paddingVertical: 11,
    paddingHorizontal: 26,
    borderRadius: 12,
  },
  btnReintentarTexto: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  tarjetaVacio: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#EFE9DE',
    borderRadius: 18,
    padding: 32,
    alignItems: 'center',
    gap: 8,
  },
  vacioIcono: {
    fontSize: 30,
  },
  vacioTitulo: {
    fontSize: 15,
    fontWeight: '800',
    color: '#1D2433',
  },
  vacioTexto: {
    fontSize: 13,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 19,
  },
});
