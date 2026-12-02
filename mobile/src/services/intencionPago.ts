// src/services/intencionPago.ts
//
// Persistencia local de la intención de pago Checkout Pro.
// Conserva idempotencyKey + compraId para que reabrir/reintentar no duplique
// pagos (409 PAGO_YA_INICIADO) y para consultar el estado real del pago existente.

import AsyncStorage from '@react-native-async-storage/async-storage';

/** Clave única del almacén: una sola intención activa a la vez. */
export const INTENCION_PAGO_STORAGE_KEY = '@cloudcoffee:intencion-pago';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface IntencionPago {
  /** Compra ya creada en Order. Vacía si el usuario aún no confirmó. */
  compraId?: string;
  /** Se envía como Idempotency-Key en POST /v1/compras/{compraId}/pago. */
  idempotencyKey: string;
}

/** UUID v4 para Idempotency-Key. */
export function generarIdempotencyKey(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function esIntencionValida(valor: unknown): valor is IntencionPago {
  if (!valor || typeof valor !== 'object') {
    return false;
  }

  const candidato = valor as Partial<IntencionPago>;
  const compraIdValida =
    candidato.compraId === undefined ||
    (typeof candidato.compraId === 'string' && candidato.compraId.length > 0);

  return (
    compraIdValida &&
    typeof candidato.idempotencyKey === 'string' &&
    UUID_V4.test(candidato.idempotencyKey)
  );
}

/**
 * Lee la intención guardada. Un dato ausente o corrupto se trata como "no hay
 * intención". Se ignoran campos extra (p.ej. escenario de versiones anteriores).
 */
export async function leerIntencionPago(): Promise<IntencionPago | null> {
  try {
    const crudo = await AsyncStorage.getItem(INTENCION_PAGO_STORAGE_KEY);
    if (!crudo) {
      return null;
    }

    const parseado: unknown = JSON.parse(crudo);
    if (!esIntencionValida(parseado)) {
      return null;
    }

    return {
      compraId: parseado.compraId,
      idempotencyKey: parseado.idempotencyKey,
    };
  } catch {
    return null;
  }
}

/** Guarda (o actualiza) la intención activa. */
export async function guardarIntencionPago(intencion: IntencionPago): Promise<void> {
  await AsyncStorage.setItem(INTENCION_PAGO_STORAGE_KEY, JSON.stringify(intencion));
}

/** Cierra la intención: el pago terminó o se inició una compra nueva. */
export async function limpiarIntencionPago(): Promise<void> {
  await AsyncStorage.removeItem(INTENCION_PAGO_STORAGE_KEY);
}
