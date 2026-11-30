import { request } from './httpClient';
import type { PurchaseOrder } from './purchases';

/** Credencial de retiro emitida por Order (INT2-54). `codigo` es un token opaco: no codifica orden ni estado. */
export interface PickupCode {
  ordenId: string;
  codigo: string;
  expiraAt: string;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Solo Order decide cuándo hay QR: la web lo pide únicamente con la orden lista y dentro del plazo. */
export function pickupCodeEnabled(order: PurchaseOrder, now = Date.now()): boolean {
  if (order.estado !== 'listo_para_retiro') return false;
  if (!order.retiroHasta) return true;
  const limit = Date.parse(order.retiroHasta);
  return Number.isNaN(limit) || now < limit;
}

export async function getPickupCode(orderId: string, signal?: AbortSignal): Promise<PickupCode> {
  const code = await request<PickupCode>(`/v1/orders/${encodeURIComponent(orderId)}/qr`, { signal });
  // Se muestra tal cual lo emite el servidor; una respuesta con otra forma no se representa como QR.
  if (!code || code.ordenId !== orderId || !TOKEN.test(code.codigo ?? '') || Number.isNaN(Date.parse(code.expiraAt))) {
    throw new Error('Credencial de retiro inválida');
  }
  return code;
}

/** Mensaje legible para cada estado de la orden mientras no hay QR que mostrar. */
export function pickupStatusMessage(order: PurchaseOrder & { entregadoAt?: string | null }): string {
  switch (order.estado) {
    case 'revision_requerida':
    case 'pendiente_pago':
      return 'El QR aparecerá cuando se confirme el pago y la cafetería prepare tu pedido.';
    case 'pagado':
      return 'Tu pedido se está preparando. El QR aparecerá cuando esté listo para retirar.';
    case 'listo_para_retiro':
      return 'Tu pedido está listo para retirar.';
    case 'entregado':
      return 'Pedido entregado. El código de retiro ya no es válido.';
    case 'no_retirado_pendiente_revision':
    case 'no_retirado_final':
      return 'El plazo de retiro terminó. El código ya no es válido.';
    case 'cancelado':
      return 'La orden fue cancelada. No tiene código de retiro.';
    default:
      return 'El código de retiro no está disponible.';
  }
}
