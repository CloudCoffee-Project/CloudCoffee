// src/app/(cliente)/checkout.tsx
//
// Pantalla de checkout (finalización de pedido): recopila datos y envía
// POST /v1/compras. Luego inicia el pago con
// POST /v1/compras/{compraId}/pago { canalRetorno: 'mobile' } (Checkout Pro) o
// { escenario } cuando EXPO_PUBLIC_PAYMENT_MODE=simulado.
//
// Flujo:
//   - Valida formulario localmente antes de llamar al backend.
//   - Crea compra (o reutiliza compraId de intención guardada).
//   - Consulta GET /v1/compras/{compraId}/pago primero: si ya existe pago, navega
//     a resultado-pago con estado real (sin cobrar de nuevo).
//   - Si no existe pago, inicia Checkout Pro y abre initPoint en navegador.
//   - El retorno del navegador/App Link es solo señal visual; el estado real se
//     confirma siempre con GET /v1/compras/{compraId}/pago.
//   - El carrito se vacía solo cuando el pago real queda aprobado.
//
// Idempotencia: la intención (idempotencyKey + compraId) se persiste en
// AsyncStorage para reintentos/reaperturas sin duplicar pagos.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Presionable } from '../../components/Presionable';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AxiosError } from 'axios';

import { useCarrito } from '../../context/CarritoContext';
import { PAGO_SIMULADO } from '../../config/pago';
import { obtenerPerfil } from '../../services/auth';
import { ApiProblem, getAccessToken, toApiError } from '../../services/httpClient';
import {
  abrirCheckoutMercadoPago,
  consultarPago,
  crearCompra,
  ESTADO_COMPRA_REVISION_REQUERIDA,
  esPagoPendiente,
  generarIdempotencyKey,
  iniciarPago,
  mensajeErrorPago,
  type DatosEntregaCompra,
  type ItemCarrito as ItemCarritoPago,
} from '../../services/pagos';
import {
  guardarIntencionPago,
  leerIntencionPago,
  limpiarIntencionPago,
  type IntencionPago,
} from '../../services/intencionPago';
import { tokens } from '../../theme/tokens';
import type { PerfilUsuario } from '../../types/domain';

type Vista = 'revision' | 'revision_requerida' | 'realizada' | 'fallo';

// CloudCoffee solo retira en cafetería: no hay envío a domicilio, así que no hay
// método de entrega que elegir ni despacho que sumar. El retiro es siempre el
// punto de retiro donde está cada cafetería del carrito.
const METODO_ENTREGA = 'retiro' as const;

// Mensaje del estado 401/403 según la especificación (el aviso de "Nada se
// cobró y tu carrito sigue listo" vive en la vista de fallo, debajo).
const TEXTO_AUTH =
  'Se requiere autenticación válida para acceder a este recurso. Nada se cobró y tu carrito sigue listo.';

interface FormularioEntrega {
  nombre: string;
  correo: string;
  telefono: string;
}

// El perfil trae nombre y apellido separados; el checkout pide un solo campo.
function datosDesdePerfil(perfil: PerfilUsuario): FormularioEntrega {
  return {
    nombre: [perfil.nombre, perfil.apellido].filter(Boolean).join(' ').trim(),
    correo: perfil.email ?? '',
    telefono: perfil.telefono ?? '',
  };
}

function textoUnico(valor: string | string[] | undefined): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}

function formatearPrecio(precio: number): string {
  return `$${precio.toLocaleString('es-CL')}`;
}

function validarFormulario(form: FormularioEntrega): Record<string, string> {
  const errores: Record<string, string> = {};

  if (form.nombre.trim().length < 3) {
    errores.nombre = 'Ingresa tu nombre completo.';
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.correo.trim())) {
    errores.correo = 'Ingresa un correo electrónico válido.';
  }

  const digitos = form.telefono.replace(/\D/g, '');
  if (digitos.length < 7 || digitos.length > 15) {
    errores.telefono = 'Ingresa un teléfono válido (solo números).';
  }

  return errores;
}

export default function CheckoutScreen() {
  const router = useRouter();
  const { items, total, unidades, grupos, vaciar } = useCarrito();

  const params = useLocalSearchParams<{
    estado?: string;
    mensaje?: string;
    compraId?: string;
    montoTotal?: string;
  }>();
  const compraIdParam = textoUnico(params.compraId);

  // La vista arranca donde la deje el flujo (o el parámetro para demos/tests):
  // "revision" muestra el resumen; "realizada", "revision_requerida" y "fallo"
  // el resultado de mandar la compra. Es una sola pantalla: no hay ruta aparte
  // para el resultado.
  const [vista, setVista] = useState<Vista>(() => {
    if (
      params.estado === 'realizada' ||
      params.estado === 'revision_requerida' ||
      params.estado === 'fallo'
    ) {
      return params.estado;
    }
    return 'revision';
  });
  const [compraId, setCompraId] = useState<string | undefined>(params.compraId);
  const [montoTotal, setMontoTotal] = useState<number | undefined>(
    params.montoTotal ? Number(params.montoTotal) : undefined
  );
  const [mensajeError, setMensajeError] = useState<string | undefined>(params.mensaje);
  const [procesando, setProcesando] = useState(false);
  // Intención persistida (idempotencyKey + compraId) para reintentos seguros.
  const [intencion, setIntencion] = useState<IntencionPago | null>(null);

  // Datos de entrega y facturación (formulario validado al confirmar).
  const [formulario, setFormulario] = useState<FormularioEntrega>({
    nombre: '',
    correo: '',
    telefono: '',
  });
  const [errores, setErrores] = useState<Record<string, string>>({});

  // A2 (INT4-127): copia original del perfil, usada por "Usar mis datos". No se
  // reescribe cuando el usuario edita los campos, así que siempre se puede
  // volver a los valores que trajo el backend.
  const [perfilOriginal, setPerfilOriginal] = useState<FormularioEntrega | null>(null);
  // Arranca en true porque la consulta se dispara al montar; el efecto solo lo
  // cierra cuando llega la respuesta (o el error). Evita un setState síncrono.
  const [cargandoPerfil, setCargandoPerfil] = useState(true);
  const [errorPerfil, setErrorPerfil] = useState(false);

  // Al reabrir, si hay compra con pago existente, consultar estado real y navegar.
  useEffect(() => {
    let activo = true;

    void (async (): Promise<void> => {
      const guardada = await leerIntencionPago();
      if (!activo || !guardada) {
        return;
      }

      setIntencion(guardada);

      const compraReanudada = compraIdParam ?? guardada.compraId;
      if (!compraReanudada) {
        return;
      }

      setCompraId(compraReanudada);
      try {
        const pago = await consultarPago(compraReanudada);
        if (!activo) {
          return;
        }

        router.replace({
          pathname: '/resultado-pago',
          params: { compraId: compraReanudada, pagoId: pago.pagoId },
        });

        if (esPagoPendiente(pago)) {
          return;
        }

        await limpiarIntencionPago();
        if (activo) {
          setIntencion(null);
        }
      } catch (thrown) {
        const apiError = toApiError(thrown as AxiosError<ApiProblem>);
        if (apiError.status === 404) {
          return;
        }
        console.warn('[Checkout] No se pudo consultar el pago previo:', apiError.message);
      }
    })();

    return () => {
      activo = false;
    };
  }, [compraIdParam, router]);

  // A2 (INT4-127): precarga al abrir la pantalla. Si el perfil tarda o falla,
  // el usuario puede escribir igual: no se bloquea la compra y nunca se pisa lo
  // que ya haya tipeado cuando la consulta termina.
  useEffect(() => {
    let activo = true;

    void (async (): Promise<void> => {
      try {
        const perfil = await obtenerPerfil();
        if (!activo) {
          return;
        }

        const datos = datosDesdePerfil(perfil);
        setPerfilOriginal(datos);
        setFormulario((prev) => ({
          nombre: prev.nombre || datos.nombre,
          correo: prev.correo || datos.correo,
          telefono: prev.telefono || datos.telefono,
        }));
      } catch {
        if (activo) {
          setErrorPerfil(true);
        }
      } finally {
        if (activo) {
          setCargandoPerfil(false);
        }
      }
    })();

    return () => {
      activo = false;
    };
  }, []);

  const cambiarCampo = useCallback((campo: keyof FormularioEntrega, valor: string): void => {
    setFormulario((prev) => ({ ...prev, [campo]: valor }));
    // Al editar se limpia el error de ese campo: el usuario ya lo está viendo.
    setErrores((prev) => (prev[campo] ? { ...prev, [campo]: '' } : prev));
  }, []);

  const usarMisDatos = useCallback((): void => {
    if (!perfilOriginal) {
      return;
    }
    setFormulario(perfilOriginal);
    setErrores({});
  }, [perfilOriginal]);

  const confirmar = useCallback(async (): Promise<void> => {
    const erroresForm = validarFormulario(formulario);
    setErrores(erroresForm);
    if (Object.values(erroresForm).some(Boolean)) {
      return;
    }

    setProcesando(true);

    try {
      const accessToken = getAccessToken();
      if (!accessToken) {
        setMensajeError(TEXTO_AUTH);
        setVista('fallo');
        return;
      }

      const payload: ItemCarritoPago[] = items.map((linea) => ({
        ofertaId: linea.ofertaId,
        cantidad: linea.cantidad,
      }));

      const datosEntrega: DatosEntregaCompra = {
        nombre: formulario.nombre.trim(),
        correo: formulario.correo.trim(),
        telefono: formulario.telefono.trim(),
        metodoEntrega: METODO_ENTREGA,
      };

      let intencionActual: IntencionPago = intencion ?? {
        idempotencyKey: generarIdempotencyKey(),
      };

      let compraIdResuelto = compraIdParam ?? intencionActual.compraId;

      if (!compraIdResuelto) {
        const compra = await crearCompra(payload, accessToken, datosEntrega);

        if (compra.estado === ESTADO_COMPRA_REVISION_REQUERIDA) {
          vaciar();
          setCompraId(compra.compraId);
          setMontoTotal(compra.montoTotal);
          await limpiarIntencionPago();
          setIntencion(null);
          setVista('revision_requerida');
          return;
        }

        compraIdResuelto = compra.compraId;
        setMontoTotal(compra.montoTotal);
      }

      intencionActual = { ...intencionActual, compraId: compraIdResuelto };
      await guardarIntencionPago(intencionActual);
      setCompraId(compraIdResuelto);
      setIntencion(intencionActual);

      // Consultar pago existente antes de iniciar uno nuevo.
      let pago = null as Awaited<ReturnType<typeof consultarPago>> | null;
      try {
        pago = await consultarPago(compraIdResuelto);
      } catch (thrown) {
        const apiError = toApiError(thrown as AxiosError<ApiProblem>);
        if (apiError.status !== 404) {
          console.warn('[Checkout] No se pudo consultar el pago previo:', apiError.message);
        }
      }

      if (!pago) {
        try {
          pago = await iniciarPago(compraIdResuelto, intencionActual.idempotencyKey);
        } catch (thrown) {
          const apiError = toApiError(thrown as AxiosError<ApiProblem>);
          if (apiError.status === 409 && apiError.problem?.code === 'PAGO_YA_INICIADO') {
            pago = await consultarPago(compraIdResuelto);
          } else {
            throw thrown;
          }
        }
      }

      // Abrir Checkout Pro solo si hay initPoint y el pago sigue pendiente.
      if (pago.initPoint && esPagoPendiente(pago)) {
        await abrirCheckoutMercadoPago(pago.initPoint);
        // El retorno es solo señal visual: consultar estado real.
        // Poll corto: el webhook puede tardar unos segundos tras pagar en MP.
        for (let intento = 0; intento < 4; intento += 1) {
          try {
            pago = await consultarPago(compraIdResuelto);
            if (!esPagoPendiente(pago)) break;
          } catch (thrown) {
            console.warn(
              '[Checkout] No se pudo consultar pago tras retorno:',
              toApiError(thrown as AxiosError<ApiProblem>).message
            );
            break;
          }
          if (intento < 3) {
            await new Promise((r) => setTimeout(r, 2000));
          }
        }
      }

      if (pago.estado === 'aprobado') {
        vaciar();
      }

      if (!esPagoPendiente(pago)) {
        await limpiarIntencionPago();
        setIntencion(null);
      }

      router.replace({
        pathname: '/resultado-pago',
        params: { compraId: compraIdResuelto, pagoId: pago.pagoId },
      });
    } catch (thrown) {
      const apiError = toApiError(thrown as AxiosError<ApiProblem>);
      console.error('[Checkout] No se pudo procesar el pago:', apiError.message);
      const esAuth = apiError.status === 401 || apiError.status === 403;
      setMensajeError(esAuth ? TEXTO_AUTH : mensajeErrorPago(thrown));
      setVista('fallo');
    } finally {
      setProcesando(false);
    }
  }, [items, formulario, intencion, compraIdParam, vaciar, router]);

  const volverAlCarrito = useCallback((): void => {
    router.back();
  }, [router]);

  // Una cafetería: se retira en ese punto. Varias: el pedido se coordina en
  // varios, que es lo que el backend va a tener que generar como órdenes.
  const origen =
    grupos.length > 1
      ? `📍 Retiro programado en ${grupos.length} puntos de entrega`
      : grupos.length === 1
        ? `📍 Retiro en: ${grupos[0].cafeteriaNombre}`
        : 'Carrito sin productos';

  let contenido: ReactNode;

  if (vista === 'revision_requerida') {
    // INT4-36: el backend registró la compra pero la dejó en revisión. No es
    // un éxito ("realizada") ni un fallo: se avisa que quedó en revisión, con
    // el número de orden y sin ofrecer pagar de nuevo (misma pantalla).
    contenido = (
      <ScrollView
        contentContainerStyle={styles.resultadoContenido}
        showsVerticalScrollIndicator={false}
        testID="checkout-revision-requerida"
      >
        <View style={styles.iconoWrap}>
          <Text style={styles.icono}>🟡</Text>
        </View>

        <Text
          style={[styles.resultadoTitulo, styles.tituloRevision]}
          testID="checkout-revision-requerida-titulo"
        >
          Tu compra está en revisión
        </Text>

        <Text style={styles.resultadoMensaje} testID="checkout-revision-requerida-mensaje">
          Recibimos tu compra, pero antes de confirmarla necesita una revisión. No se cobrará de
          nuevo por esta pantalla: te avisaremos cuando se resuelva y podrás seguirla en Mis
          compras.
        </Text>

        <View style={styles.resultadoTarjeta} testID="checkout-revision-requerida-detalle">
          <View style={styles.detalleFila}>
            <Text style={styles.detalleLabel}>N° de orden</Text>
            <Text style={styles.detalleValor} testID="checkout-revision-requerida-compra">
              {compraId}
            </Text>
          </View>
          <View style={styles.detalleFila}>
            <Text style={styles.detalleLabel}>Total</Text>
            <Text style={styles.detalleTotal} testID="checkout-revision-requerida-total">
              {formatearPrecio(montoTotal ?? 0)}
            </Text>
          </View>
        </View>

        <Text style={styles.resultadoAviso} testID="checkout-revision-requerida-aviso">
          El estado se actualizará en Mis compras cuando termine la revisión.
        </Text>

        <Presionable
          style={styles.btnPrimario}
          onPress={() => router.replace('/mis-compras')}
          testID="checkout-revision-requerida-ir-compras"
        >
          <Text style={styles.btnPrimarioTexto}>Ver mis compras</Text>
        </Presionable>

        <Presionable
          style={styles.btnSecundario}
          onPress={() => router.replace('/')}
          testID="checkout-revision-requerida-volver-catalogo"
        >
          <Text style={styles.btnSecundarioTexto}>Volver al catálogo</Text>
        </Presionable>
      </ScrollView>
    );
  } else if (vista === 'realizada') {
    contenido = (
      <ScrollView
        contentContainerStyle={styles.resultadoContenido}
        showsVerticalScrollIndicator={false}
        testID="checkout-realizada"
      >
        <View style={styles.iconoWrap}>
          <Text style={styles.icono}>🛍️</Text>
        </View>

        <Text
          style={[styles.resultadoTitulo, styles.tituloExito]}
          testID="checkout-realizada-titulo"
        >
          ¡Compra realizada!
        </Text>

        <Text style={styles.resultadoMensaje} testID="checkout-realizada-mensaje">
          Tu compra llegó al backend y quedó registrada correctamente. No es necesario volver a
          pagar: puedes verla en Mis compras.
        </Text>

        <View style={styles.resultadoTarjeta} testID="checkout-realizada-detalle">
          <View style={styles.detalleFila}>
            <Text style={styles.detalleLabel}>N° de orden</Text>
            <Text style={styles.detalleValor} testID="checkout-realizada-compra">
              {compraId}
            </Text>
          </View>
          <View style={styles.detalleFila}>
            <Text style={styles.detalleLabel}>Total</Text>
            <Text style={styles.detalleTotal} testID="checkout-realizada-total">
              {formatearPrecio(montoTotal ?? 0)}
            </Text>
          </View>
        </View>

        <Presionable
          style={styles.btnPrimario}
          onPress={() => router.replace('/mis-compras')}
          testID="checkout-realizada-ir-compras"
        >
          <Text style={styles.btnPrimarioTexto}>Ver mis compras</Text>
        </Presionable>

        <Presionable
          style={styles.btnSecundario}
          onPress={() => router.replace('/')}
          testID="checkout-realizada-volver-catalogo"
        >
          <Text style={styles.btnSecundarioTexto}>Volver al catálogo</Text>
        </Presionable>
      </ScrollView>
    );
  } else if (vista === 'fallo') {
    contenido = (
      <ScrollView
        contentContainerStyle={styles.resultadoContenido}
        showsVerticalScrollIndicator={false}
        testID="checkout-fallo"
      >
        <View style={styles.iconoWrap}>
          <Text style={styles.icono}>⚠️</Text>
        </View>

        <Text style={[styles.resultadoTitulo, styles.tituloFallo]} testID="checkout-fallo-titulo">
          No pudimos realizar tu compra
        </Text>

        <Text style={styles.resultadoMensaje} testID="checkout-fallo-mensaje">
          {mensajeError ?? 'La compra no llegó al backend, así que no se registró nada.'}
        </Text>

        <Text style={styles.resultadoAviso} testID="checkout-fallo-aviso">
          Nada se cobró y tu carrito sigue listo para que lo intentes de nuevo.
        </Text>

        <Presionable
          style={styles.btnPrimario}
          onPress={() => {
            setMensajeError(undefined);
            setErrores({});
            setVista('revision');
          }}
          testID="checkout-fallo-reintentar"
        >
          <Text style={styles.btnPrimarioTexto}>Volver a intentar</Text>
        </Presionable>

        <Presionable
          style={styles.btnSecundario}
          onPress={() => router.replace('/carrito')}
          testID="checkout-fallo-volver-carrito"
        >
          <Text style={styles.btnSecundarioTexto}>Volver al carrito</Text>
        </Presionable>
      </ScrollView>
    );
  } else if (items.length === 0) {
    // El carrito se vació al crear la orden, o el usuario llegó directo por
    // URL. No hay nada que confirmar, así que se ofrece volver al catálogo en
    // vez de un botón de pagar que no podría hacer nada.
    contenido = (
      <View style={styles.tarjetaVacio} testID="checkout-vacio">
        <Text style={styles.vacioIcono}>🧾</Text>
        <Text style={styles.vacioTitulo}>No hay nada que confirmar</Text>
        <Text style={styles.vacioTexto}>
          Tu carrito está vacío. Agrega cafés y snacks desde el catálogo para iniciar una compra.
        </Text>
        <Presionable
          style={styles.btnPrimario}
          onPress={() => router.replace('/(cliente)')}
          testID="checkout-ir-catalogo"
        >
          <Text style={styles.btnPrimarioTexto}>Explorar Catálogo</Text>
        </Presionable>
      </View>
    );
  } else {
    contenido = (
      <ScrollView
        contentContainerStyle={styles.contenido}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        testID="checkout-scroll"
      >
        <View style={styles.progreso} testID="checkout-progreso">
          <View style={[styles.paso, styles.pasoCompletado]}>
            <Text style={styles.pasoTexto}>1. Carrito ✓</Text>
          </View>
          <View style={styles.pasoLinea} />
          <View style={[styles.paso, styles.pasoCompletado]}>
            <Text style={styles.pasoTexto}>2. Información ✓</Text>
          </View>
          <View style={styles.pasoLinea} />
          <View style={[styles.paso, styles.pasoActivo]}>
            <Text style={styles.pasoTextoActivo}>3. Pago & Revisión</Text>
          </View>
        </View>

        {/* Resumen del pedido: total a pagar + líneas por punto de retiro */}
        <View style={styles.resumenCabecera} testID="checkout-resumen">
          <Text style={styles.resumenLabel}>
            {unidades} {unidades === 1 ? 'producto' : 'productos'} ·{' '}
            {grupos.length === 1 ? '1 punto de retiro' : `${grupos.length} puntos de retiro`}
          </Text>
          <Text style={styles.total} testID="checkout-total">
            {formatearPrecio(total)}
          </Text>
        </View>

        {grupos.map((grupo) => (
          <View
            key={grupo.cafeteriaId}
            style={styles.grupoCard}
            testID={`checkout-grupo-${grupo.cafeteriaId}`}
          >
            <View style={styles.grupoHeader}>
              <View style={styles.grupoTitulo}>
                <Text style={styles.grupoPin}>📍</Text>
                <Text style={styles.grupoNombre}>{grupo.cafeteriaNombre}</Text>
              </View>
              <Text style={styles.grupoBadge} testID={`checkout-grupo-badge-${grupo.cafeteriaId}`}>
                {grupo.unidades} {grupo.unidades === 1 ? 'producto' : 'productos'}
              </Text>
            </View>

            {grupo.items.map((linea) => (
              <View
                key={linea.ofertaId}
                style={styles.itemFila}
                testID={`checkout-item-${linea.ofertaId}`}
              >
                <Text style={styles.itemCantidad}>{linea.cantidad}×</Text>
                <Text style={styles.itemNombre} numberOfLines={1}>
                  {linea.productoNombre}
                </Text>
                <Text
                  style={styles.itemSubtotal}
                  testID={`checkout-item-subtotal-${linea.ofertaId}`}
                >
                  {formatearPrecio(linea.precioUnitario * linea.cantidad)}
                </Text>
              </View>
            ))}

            <View style={styles.grupoSubtotalFila}>
              <Text style={styles.grupoSubtotalTexto}>Subtotal</Text>
              <Text
                style={styles.grupoSubtotalValor}
                testID={`checkout-grupo-subtotal-${grupo.cafeteriaId}`}
              >
                {formatearPrecio(grupo.subtotal)}
              </Text>
            </View>
          </View>
        ))}

        {/* Desglose de precios: subtotal, despacho, impuestos y total final */}
        <View style={styles.desglose} testID="checkout-desglose">
          <View style={styles.desgloseFila}>
            <Text style={styles.desgloseTexto}>Subtotal</Text>
            <Text style={styles.desgloseValor} testID="checkout-desglose-subtotal">
              {formatearPrecio(total)}
            </Text>
          </View>
          <View style={styles.desgloseFila}>
            <Text style={styles.desgloseTexto}>Despacho · Retiro en cafetería</Text>
            <Text style={styles.desgloseValor} testID="checkout-desglose-despacho">
              $0
            </Text>
          </View>
          <View style={styles.desgloseFila}>
            <Text style={styles.desgloseTexto}>Impuestos</Text>
            <Text style={styles.desgloseValor} testID="checkout-desglose-impuestos">
              Incluidos
            </Text>
          </View>
        </View>

        {/* Datos de entrega y facturación (campos validados) */}
        <View style={styles.formSeccion} testID="checkout-form-entrega">
          <Text style={styles.seccionTitulo}>Datos de entrega y facturación</Text>

          {cargandoPerfil && (
            <View style={styles.perfilAviso} testID="checkout-perfil-cargando">
              <ActivityIndicator size="small" color={tokens.colores.azul} />
              <Text style={styles.perfilAvisoTexto}>Cargando tus datos…</Text>
            </View>
          )}
          {errorPerfil && (
            <Text style={styles.perfilAvisoError} testID="checkout-perfil-error">
              No pudimos cargar tus datos. Podés completarlos igual.
            </Text>
          )}

          {/* Sin envío a domicilio no hay nada que elegir: el retiro en
              cafetería es el único método, así que se informa en vez de fingir
              un selector con una sola opción. */}
          <Text style={styles.campoLabel}>Método de entrega</Text>
          <View
            style={[styles.opcionEntrega, styles.opcionEntregaActiva]}
            testID="checkout-metodo-retiro"
          >
            <Text style={styles.opcionEntregaIcono}>🏪</Text>
            <View style={styles.opcionEntregaInfo}>
              <Text style={styles.opcionEntregaNombre}>Retiro en cafetería</Text>
              <Text style={styles.opcionEntregaDetalle} testID="checkout-entrega-detalle">
                {origen}
              </Text>
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.campoLabel}>Nombre completo</Text>
            <TextInput
              value={formulario.nombre}
              onChangeText={(valor) => cambiarCampo('nombre', valor)}
              placeholder="Ej: María Fernanda López"
              placeholderTextColor="#A89F95"
              autoCapitalize="words"
              editable
              style={[styles.input, errores.nombre ? styles.inputError : null]}
              testID="checkout-nombre"
            />
            {!!errores.nombre && (
              <Text style={styles.campoError} testID="checkout-error-nombre">
                {errores.nombre}
              </Text>
            )}
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.campoLabel}>Correo electrónico</Text>
            <TextInput
              value={formulario.correo}
              onChangeText={(valor) => cambiarCampo('correo', valor)}
              placeholder="ejemplo@ca.cloudcoffee.cl"
              placeholderTextColor="#A89F95"
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              editable
              style={[styles.input, errores.correo ? styles.inputError : null]}
              testID="checkout-correo"
            />
            {!!errores.correo && (
              <Text style={styles.campoError} testID="checkout-error-correo">
                {errores.correo}
              </Text>
            )}
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.campoLabel}>Teléfono de contacto</Text>
            <TextInput
              value={formulario.telefono}
              onChangeText={(valor) => cambiarCampo('telefono', valor)}
              placeholder="+56 9 1234 5678"
              placeholderTextColor="#A89F95"
              keyboardType="phone-pad"
              editable
              style={[styles.input, errores.telefono ? styles.inputError : null]}
              testID="checkout-telefono"
            />
            {!!errores.telefono && (
              <Text style={styles.campoError} testID="checkout-error-telefono">
                {errores.telefono}
              </Text>
            )}
          </View>

          {!!perfilOriginal && (
            <Presionable
              style={styles.botonUsarDatos}
              onPress={usarMisDatos}
              testID="checkout-usar-mis-datos"
            >
              <Text style={styles.botonUsarDatosTexto}>Usar mis datos</Text>
            </Presionable>
          )}
        </View>

        <View style={styles.pagoSeccion} testID="checkout-pago-seccion">
          <Text style={styles.seccionTitulo}>Método de Pago</Text>
          <View style={styles.metodoPago} testID="checkout-metodo-pago">
            <Text style={styles.metodoPagoIcono}>💳</Text>
            <View style={styles.metodoPagoInfo}>
              <Text style={styles.metodoPagoNombre}>
                {PAGO_SIMULADO ? 'Pago de prueba (simulado)' : 'Mercado Pago (Checkout Pro)'}
              </Text>
              <Text style={styles.metodoPagoDetalle}>
                {PAGO_SIMULADO
                  ? 'El backend de desarrollo aprobará el pago al confirmar. No se te cobrará nada ni saldrás de la app.'
                  : 'Te llevaremos a Mercado Pago para completar el pago. Al volver, confirmaremos el estado real con el backend antes de habilitar el retiro.'}
              </Text>
            </View>
          </View>
          {!!intencion?.compraId && (
            <View style={styles.avisoReanudacion} testID="checkout-intencion-recuperada">
              <Text style={styles.avisoReanudacionTexto}>
                Retomamos tu compra anterior: primero consultaremos el estado real del pago para no
                cobrarte dos veces.
              </Text>
            </View>
          )}
        </View>

        <Presionable
          style={[styles.btnPrimario, styles.btnConfirmar, procesando && styles.btnDeshabilitado]}
          onPress={confirmar}
          disabled={procesando}
          testID="checkout-confirmar"
        >
          {procesando ? (
            <ActivityIndicator color="#FFFFFF" testID="checkout-procesando" />
          ) : (
            <Text style={styles.btnPrimarioTexto} testID="checkout-confirmar-texto">
              {`Confirmar y Pagar ${formatearPrecio(total)}`}
            </Text>
          )}
        </Presionable>

        <Text style={styles.nota} testID="checkout-nota">
          {PAGO_SIMULADO
            ? 'Al confirmar se validan tus datos y se crea la compra. El pago de prueba se aprueba en el backend y podrás seguir el retiro o el seguimiento.'
            : 'Al confirmar se validan tus datos y se crea la compra. Luego abrirás Mercado Pago y, al volver, consultaremos el estado real antes de mostrarte el retiro o el seguimiento.'}
        </Text>
      </ScrollView>
    );
  }

  return (
    <SafeAreaView style={styles.pantalla} edges={['top', 'bottom']}>
      {vista === 'revision' && (
        <Presionable style={styles.botonVolver} onPress={volverAlCarrito} testID="checkout-volver">
          <Text style={styles.botonVolverTexto}>← Volver al carrito</Text>
        </Presionable>
      )}

      {vista === 'revision' && (
        <View style={styles.header}>
          <Text style={styles.badge}>CHECKOUT</Text>
          <Text style={styles.titulo}>Pago y Revisión</Text>
          <Text style={styles.subtitulo}>
            Confirma tus datos, la entrega y el método de pago antes de finalizar la compra.
          </Text>
        </View>
      )}

      {contenido}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  pantalla: {
    flex: 1,
    backgroundColor: tokens.colores.fondo,
  },
  botonVolver: {
    alignSelf: 'flex-start',
    paddingHorizontal: tokens.espaciado['2xl'],
    paddingTop: tokens.espaciado.xl,
    paddingBottom: tokens.espaciado.xs,
  },
  botonVolverTexto: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  header: {
    paddingHorizontal: tokens.espaciado['2xl'],
    paddingTop: tokens.espaciado.md,
    paddingBottom: tokens.espaciado.xl,
    gap: tokens.espaciado.sm,
  },
  badge: {
    alignSelf: 'flex-start',
    backgroundColor: tokens.colores.amarilloFondo,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.amarilloBorde,
    borderRadius: tokens.radios.grande,
    paddingHorizontal: tokens.espaciado.lg,
    paddingVertical: tokens.espaciado.xs,
    color: tokens.colores.amarilloTexto,
    fontSize: tokens.tipografia.tamano.etiqueta,
    fontWeight: tokens.tipografia.peso.extranegrita,
    letterSpacing: tokens.tipografia.tracking.amplio,
  },
  titulo: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.titulo,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },
  subtitulo: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.detalle,
    lineHeight: tokens.tipografia.interlineado.normal,
  },
  contenido: {
    paddingHorizontal: tokens.espaciado['2xl'],
    paddingBottom: tokens.espaciado['5xl'],
    gap: tokens.espaciado.xxl,
  },

  // Progreso de pasos (mockup: 1. Carrito ✓ · 2. Información ✓ · 3. Pago & Revisión)
  progreso: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaciado.sm,
  },
  paso: {
    borderRadius: tokens.radios.xl,
    paddingHorizontal: tokens.espaciado.lg,
    paddingVertical: tokens.espaciado.sm,
  },
  pasoCompletado: {
    backgroundColor: tokens.colores.infoSuave,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.infoChip,
  },
  pasoActivo: {
    backgroundColor: tokens.colores.azul,
  },
  pasoTexto: {
    color: tokens.colores.azulFuerte,
    fontSize: tokens.tipografia.tamano.pie,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },
  pasoTextoActivo: {
    color: tokens.colores.superficie,
    fontSize: tokens.tipografia.tamano.pie,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },
  pasoLinea: {
    flex: 1,
    height: tokens.grosores.grueso,
    backgroundColor: tokens.colores.infoChip,
    borderRadius: tokens.radios.pildora,
  },

  // Resumen arriba: el número grande que el usuario viene a confirmar.
  resumenCabecera: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxxl,
    paddingHorizontal: tokens.espaciado.xxxl,
    paddingVertical: tokens.espaciado.xxl,
    gap: tokens.espaciado.xs,
  },
  resumenLabel: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.detalle,
  },
  total: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.tituloPantalla,
    fontWeight: tokens.tipografia.peso.negro,
    letterSpacing: tokens.tipografia.tracking.apretado,
  },

  grupoCard: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxxl,
    padding: tokens.espaciado.xxl,
    gap: tokens.espaciado.lg,
  },
  grupoHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.espaciado.lg,
    borderBottomWidth: tokens.grosores.fino,
    borderBottomColor: tokens.colores.bordeCalido,
    paddingBottom: tokens.espaciado.md,
  },
  grupoTitulo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaciado.sm,
    flex: 1,
  },
  grupoPin: {
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
  },
  grupoNombre: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.extranegrita,
    flex: 1,
  },
  grupoBadge: {
    color: tokens.colores.azulFuerte,
    backgroundColor: tokens.colores.infoSuave,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.infoChip,
    borderRadius: tokens.radios.md,
    paddingHorizontal: tokens.espaciado.md,
    paddingVertical: tokens.espaciado.xxs,
    fontSize: tokens.tipografia.tamano.pie,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  itemFila: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaciado.md,
  },
  itemCantidad: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.extranegrita,
    // Ancho mínimo de la columna de cantidad (layout).
    minWidth: tokens.espaciado['22'],
  },
  itemNombre: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.semibold,
    flex: 1,
  },
  itemSubtotal: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },
  grupoSubtotalFila: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.espaciado.lg,
    borderTopWidth: tokens.grosores.fino,
    borderTopColor: tokens.colores.bordeCalido,
    paddingTop: tokens.espaciado.md,
  },
  grupoSubtotalTexto: {
    color: tokens.colores.textoGris,
    fontSize: tokens.tipografia.tamano.detalle,
  },
  grupoSubtotalValor: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },

  // Desglose de precios (subtotal, despacho, impuestos)
  desglose: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxxl,
    paddingHorizontal: tokens.espaciado.xxxl,
    paddingVertical: tokens.espaciado.xl,
    gap: tokens.espaciado.md,
  },
  desgloseFila: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.espaciado.lg,
  },
  desgloseTexto: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.detalle,
    flex: 1,
  },
  desgloseValor: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },

  // Datos de entrega y facturación
  formSeccion: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxxl,
    padding: tokens.espaciado.xxxl,
    gap: tokens.espaciado.xl,
  },
  seccionTitulo: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },
  campoLabel: {
    color: tokens.colores.textoGris,
    fontSize: tokens.tipografia.tamano.detalle,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  inputGroup: {
    gap: tokens.espaciado.sm,
  },
  input: {
    backgroundColor: tokens.colores.fondo,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.lg,
    paddingHorizontal: tokens.espaciado.xl,
    paddingVertical: tokens.espaciado.xl,
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpoMedio,
  },
  inputError: {
    borderColor: tokens.colores.errorFuerte,
    backgroundColor: tokens.colores.errorCampoFondo,
  },
  campoError: {
    color: tokens.colores.errorFuerte,
    fontSize: tokens.tipografia.tamano.etiqueta,
    lineHeight: tokens.tipografia.interlineado.apretado,
  },
  perfilAviso: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaciado.sm,
  },
  perfilAvisoTexto: {
    color: tokens.colores.textoGris,
    fontSize: tokens.tipografia.tamano.etiqueta,
  },
  perfilAvisoError: {
    color: tokens.colores.errorFuerte,
    fontSize: tokens.tipografia.tamano.etiqueta,
  },
  botonUsarDatos: {
    alignSelf: 'flex-start',
    paddingHorizontal: tokens.espaciado.lg,
    paddingVertical: tokens.espaciado.sm,
    borderRadius: tokens.radios.lg,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.azul,
  },
  botonUsarDatosTexto: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.etiqueta,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  opcionEntrega: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaciado.lg,
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xl,
    paddingHorizontal: tokens.espaciado.xl,
    paddingVertical: tokens.espaciado.lg,
  },
  opcionEntregaActiva: {
    borderColor: tokens.colores.azul,
    backgroundColor: tokens.colores.opcionActivaFondo,
  },
  opcionEntregaIcono: {
    fontSize: tokens.tipografia.tamano.subtitulo,
  },
  opcionEntregaInfo: {
    flex: 1,
    gap: tokens.espaciado.xxs,
  },
  opcionEntregaNombre: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  opcionEntregaDetalle: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.etiqueta,
  },
  // Método de pago (INT4-128): pago simulado de Order, sin selector de resultado.
  pagoSeccion: {
    gap: tokens.espaciado.md,
  },
  metodoPago: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaciado.xl,
    backgroundColor: tokens.colores.opcionActivaFondo,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.azul,
    borderRadius: tokens.radios.xl,
    paddingHorizontal: tokens.espaciado.xl,
    paddingVertical: tokens.espaciado.xl,
  },
  metodoPagoIcono: {
    fontSize: tokens.tipografia.tamano.encabezado,
  },
  metodoPagoInfo: {
    flex: 1,
    gap: tokens.espaciado.xxs,
  },
  metodoPagoNombre: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  metodoPagoDetalle: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.etiqueta,
    lineHeight: tokens.tipografia.interlineado.apretado,
  },
  // INT4-130: intención recuperada al reabrir el checkout.
  avisoReanudacion: {
    backgroundColor: tokens.colores.amarilloFondo,
    borderWidth: tokens.grosores.fino,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.lg,
    paddingHorizontal: tokens.espaciado.xl,
    paddingVertical: tokens.espaciado.md,
  },
  avisoReanudacionTexto: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.etiqueta,
    lineHeight: tokens.tipografia.interlineado.apretado,
  },
  // Botones
  btnPrimario: {
    backgroundColor: tokens.colores.azul,
    borderRadius: tokens.radios.xl,
    paddingVertical: tokens.espaciado.xxl,
    alignItems: 'center',
  },
  btnPrimarioTexto: {
    color: tokens.colores.superficie,
    fontSize: tokens.tipografia.tamano.boton,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },
  btnSecundario: {
    borderRadius: tokens.radios.xl,
    paddingVertical: tokens.espaciado.xxl,
    alignItems: 'center',
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.infoChip,
    backgroundColor: tokens.colores.infoSuave,
  },
  btnSecundarioTexto: {
    color: tokens.colores.azulFuerte,
    fontSize: tokens.tipografia.tamano.boton,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  btnConfirmar: {
    marginTop: tokens.espaciado.xxs,
    paddingVertical: tokens.espaciado['15'],
  },
  btnDeshabilitado: {
    opacity: tokens.estados.deshabilitado,
  },
  nota: {
    color: tokens.colores.textoClaro,
    fontSize: tokens.tipografia.tamano.etiqueta,
    lineHeight: tokens.tipografia.interlineado.normal,
    textAlign: 'center',
  },

  // Resultado: vista "realizada" y "fallo" de la MISMA pantalla (no una ruta).
  resultadoContenido: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: tokens.espaciado['3xl'],
    paddingVertical: tokens.espaciado['6xl'],
    gap: tokens.espaciado.xl,
  },
  iconoWrap: {
    alignSelf: 'center',
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.pildora,
    width: tokens.tamanos.circuloResultado,
    height: tokens.tamanos.circuloResultado,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: tokens.espaciado.xs,
  },
  icono: {
    fontSize: tokens.tipografia.tamano.iconoGrande,
  },
  resultadoTitulo: {
    fontSize: tokens.tipografia.tamano.titulo,
    fontWeight: tokens.tipografia.peso.extranegrita,
    textAlign: 'center',
  },
  tituloExito: {
    color: tokens.colores.azul,
  },
  // Ámbar de "revisión requerida" (mismo tono que la pill de Mis Compras).
  tituloRevision: {
    color: tokens.colores.amarilloTextoOscuro,
  },
  tituloFallo: {
    color: tokens.colores.errorFuerte,
  },
  resultadoMensaje: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.cuerpo,
    lineHeight: tokens.tipografia.interlineado.holgado,
    textAlign: 'center',
  },
  resultadoAviso: {
    color: tokens.colores.textoClaro,
    fontSize: tokens.tipografia.tamano.etiqueta,
    lineHeight: tokens.tipografia.interlineado.normal,
    textAlign: 'center',
  },
  resultadoTarjeta: {
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxxl,
    padding: tokens.espaciado.xxl,
    gap: tokens.espaciado.md,
    marginTop: tokens.espaciado.lg,
  },
  detalleFila: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.espaciado.lg,
  },
  detalleLabel: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.detalle,
  },
  detalleValor: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.cuerpo,
    fontWeight: tokens.tipografia.peso.negrita,
  },
  detalleTotal: {
    color: tokens.colores.azul,
    fontSize: tokens.tipografia.tamano.subtitulo,
    fontWeight: tokens.tipografia.peso.negro,
  },

  // Vacío
  tarjetaVacio: {
    marginHorizontal: tokens.espaciado['2xl'],
    backgroundColor: tokens.colores.superficie,
    borderWidth: tokens.grosores.medio,
    borderStyle: 'dashed',
    borderColor: tokens.colores.bordeCalido,
    borderRadius: tokens.radios.xxxl,
    paddingVertical: tokens.espaciado['6xl'],
    paddingHorizontal: tokens.espaciado['2xl'],
    alignItems: 'center',
    gap: tokens.espaciado.lg,
  },
  vacioIcono: {
    fontSize: tokens.tipografia.tamano.iconoMedio,
  },
  vacioTitulo: {
    color: tokens.colores.tintaCliente,
    fontSize: tokens.tipografia.tamano.destacado,
    fontWeight: tokens.tipografia.peso.extranegrita,
  },
  vacioTexto: {
    color: tokens.colores.textoNeutro,
    fontSize: tokens.tipografia.tamano.detalle,
    lineHeight: tokens.tipografia.interlineado.normal,
    textAlign: 'center',
  },
});
