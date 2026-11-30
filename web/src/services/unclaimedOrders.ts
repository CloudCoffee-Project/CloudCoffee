import { getCafeteriaSaleDetail, getCafeteriaSales } from './cafeteriaSales';
import { CashierOrder, getCashierOrders, OrderStatus } from './cashierOrders';
import { ApiRequestError, request } from './httpClient';
import type { InventoryOffer } from './inventory';

export type StaffUnclaimedRole = 'CAJERO' | 'ADMIN_CAFETERIA';

export type UnclaimedDecisionType = 'REINGRESAR' | 'DESCARTAR';

export interface UnclaimedOrderItem {
  ordenItemId: string;
  ofertaId: string;
  productoId: string;
  productoNombre: string;
  cantidad: number;
  precioUnitario: number;
  subtotal: number;
}

export interface UnclaimedOrderSummary {
  ordenId: string;
  compraId: string;
  codigoOrden: string;
  cafeteriaId: string;
  cafeteriaNombre: string;
  estado: OrderStatus | string;
  montoTotal: number;
  moneda: string;
  cantidadItems: number;
  items?: UnclaimedOrderItem[];
  retiroHasta?: string | null;
  pagadoAt?: string | null;
  entregadoAt?: string | null;
  creadoAt?: string | null;
  actualizadoAt?: string | null;
  version?: number;
}

export interface UnclaimedOrderDetail extends UnclaimedOrderSummary {
  items: UnclaimedOrderItem[];
}

export interface UnclaimedOrderPage {
  content: UnclaimedOrderSummary[];
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
  first: boolean;
  last: boolean;
  empty: boolean;
}

export interface ItemDecisionDraft {
  reingresar: string;
  descartar: string;
}

export interface UnclaimedDecisionPayloadItem {
  ordenItemId: string;
  ofertaId: string;
  decision: UnclaimedDecisionType;
  cantidad: number;
}

export interface ReviewUnclaimedOrderRequest {
  items: UnclaimedDecisionPayloadItem[];
}

export interface ReviewedItemDecision {
  ordenItemId: string;
  ofertaId: string;
  productoId: string;
  decision: UnclaimedDecisionType;
  cantidad: number;
  reingresado: boolean;
}

export interface ReviewUnclaimedOrderResponse {
  orden: CashierOrder;
  revisadoPor: string;
  revisadoAt: string;
  items: ReviewedItemDecision[];
}

export interface ReviewUnclaimedOrderResult {
  data: ReviewUnclaimedOrderResponse;
  replayed: boolean;
}

export interface ItemDecisionSummaryLine {
  ordenItemId: string;
  ofertaId: string;
  productoId: string;
  productoNombre: string;
  cantidadOriginal: number;
  reingresar: number;
  descartar: number;
}

export interface ValidatedUnclaimedPlan {
  valid: boolean;
  itemErrors: Record<string, string>;
  formError: string | null;
  payload: ReviewUnclaimedOrderRequest | null;
  signature: string | null;
  summaryLines: ItemDecisionSummaryLine[];
  totalOriginal: number;
  totalReingresar: number;
  totalDescartar: number;
}

export interface UnclaimedReviewIntent {
  ordenId: string;
  signature: string;
  key: string;
}

export type UnclaimedErrorKind =
  | 'recoverable_pending'
  | 'concurrent_or_finalized'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'catalog_rejected'
  | 'unknown';

export interface ClassifiedUnclaimedError {
  kind: UnclaimedErrorKind;
  message: string;
  code: string | null;
  status: number | null;
}

export interface ListPendingUnclaimedParams {
  role: StaffUnclaimedRole;
  page?: number;
  size?: number;
  codigoOrden?: string;
  desde?: string;
  hasta?: string;
}

const INTEGER_PATTERN = /^-?\d+$/;

export function createInitialDecisionDrafts(
  items: UnclaimedOrderItem[],
  defaultDecision: UnclaimedDecisionType = 'REINGRESAR',
): Record<string, ItemDecisionDraft> {
  const drafts: Record<string, ItemDecisionDraft> = {};
  for (const item of items) {
    drafts[item.ordenItemId] =
      defaultDecision === 'REINGRESAR'
        ? { reingresar: String(item.cantidad), descartar: '0' }
        : { reingresar: '0', descartar: String(item.cantidad) };
  }
  return drafts;
}

function parseDecisionQuantity(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !INTEGER_PATTERN.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    return null;
  }
  return parsed;
}

export function validateAndBuildUnclaimedPlan(
  ordenId: string,
  orderItems: UnclaimedOrderItem[],
  drafts: Record<string, ItemDecisionDraft>,
): ValidatedUnclaimedPlan {
  if (orderItems.length === 0) {
    return {
      valid: false,
      itemErrors: {},
      formError: 'La orden no contiene ítems disponibles para revisar.',
      payload: null,
      signature: null,
      summaryLines: [],
      totalOriginal: 0,
      totalReingresar: 0,
      totalDescartar: 0,
    };
  }

  const itemErrors: Record<string, string> = {};
  const payloadItems: UnclaimedDecisionPayloadItem[] = [];
  const summaryLines: ItemDecisionSummaryLine[] = [];
  let totalOriginal = 0;
  let totalReingresar = 0;
  let totalDescartar = 0;

  for (const item of orderItems) {
    totalOriginal += item.cantidad;
    const draft = drafts[item.ordenItemId] ?? { reingresar: '', descartar: '' };
    const reingresar = parseDecisionQuantity(draft.reingresar);
    const descartar = parseDecisionQuantity(draft.descartar);

    if (reingresar === null || descartar === null) {
      itemErrors[item.ordenItemId] =
        'Ingresa cantidades enteras mayores o iguales a 0 para reingreso y descarte.';
      continue;
    }

    if (reingresar < 0 || descartar < 0 || reingresar > 100 || descartar > 100) {
      itemErrors[item.ordenItemId] =
        'Las cantidades no pueden ser negativas y deben estar entre 0 y 100.';
      continue;
    }

    const decidedSum = reingresar + descartar;
    if (decidedSum < item.cantidad) {
      itemErrors[item.ordenItemId] =
        `La suma para "${item.productoNombre}" (${decidedSum}) es incompleta: debe cubrir exactamente las ${item.cantidad} unidades originales.`;
      continue;
    }
    if (decidedSum > item.cantidad) {
      itemErrors[item.ordenItemId] =
        `La suma para "${item.productoNombre}" (${decidedSum}) supera la cantidad original (${item.cantidad}).`;
      continue;
    }

    totalReingresar += reingresar;
    totalDescartar += descartar;

    summaryLines.push({
      ordenItemId: item.ordenItemId,
      ofertaId: item.ofertaId,
      productoId: item.productoId,
      productoNombre: item.productoNombre,
      cantidadOriginal: item.cantidad,
      reingresar,
      descartar,
    });

    if (reingresar > 0) {
      payloadItems.push({
        ordenItemId: item.ordenItemId,
        ofertaId: item.ofertaId,
        decision: 'REINGRESAR',
        cantidad: reingresar,
      });
    }

    if (descartar > 0) {
      payloadItems.push({
        ordenItemId: item.ordenItemId,
        ofertaId: item.ofertaId,
        decision: 'DESCARTAR',
        cantidad: descartar,
      });
    }
  }

  if (Object.keys(itemErrors).length > 0) {
    return {
      valid: false,
      itemErrors,
      formError: 'Corrige las cantidades indicadas antes de confirmar la revisión.',
      payload: null,
      signature: null,
      summaryLines: [],
      totalOriginal,
      totalReingresar: 0,
      totalDescartar: 0,
    };
  }

  payloadItems.sort((a, b) => {
    const byItem = a.ordenItemId.localeCompare(b.ordenItemId);
    if (byItem !== 0) {
      return byItem;
    }
    return a.decision.localeCompare(b.decision);
  });

  const canonical = payloadItems.map((line) => ({
    ordenItemId: line.ordenItemId,
    decision: line.decision,
    cantidad: line.cantidad,
  }));

  return {
    valid: true,
    itemErrors: {},
    formError: null,
    payload: { items: payloadItems },
    signature: `${ordenId}:${JSON.stringify(canonical)}`,
    summaryLines,
    totalOriginal,
    totalReingresar,
    totalDescartar,
  };
}

export function resolveUnclaimedIntent(
  previous: UnclaimedReviewIntent | null,
  ordenId: string,
  signature: string,
  createKey: () => string = () => crypto.randomUUID(),
): UnclaimedReviewIntent {
  if (previous && previous.ordenId === ordenId && previous.signature === signature) {
    return previous;
  }
  return {
    ordenId,
    signature,
    key: createKey(),
  };
}

export function mapCashierOrderToUnclaimed(order: CashierOrder): UnclaimedOrderDetail {
  return {
    ordenId: order.ordenId,
    compraId: order.compraId,
    codigoOrden: order.codigoOrden,
    cafeteriaId: order.cafeteriaId,
    cafeteriaNombre: order.cafeteriaNombre,
    estado: order.estado,
    montoTotal: order.montoTotal,
    moneda: order.moneda,
    cantidadItems: order.items.length,
    items: order.items,
    retiroHasta: order.retiroHasta,
    entregadoAt: order.entregadoAt,
    creadoAt: order.creadoAt,
    actualizadoAt: order.actualizadoAt,
    version: order.version,
  };
}

export async function listPendingUnclaimedOrders(
  params: ListPendingUnclaimedParams,
  signal?: AbortSignal,
): Promise<UnclaimedOrderPage> {
  const page = params.page ?? 0;
  const size = params.size ?? 20;

  if (params.role === 'CAJERO') {
    const cashierPage = await getCashierOrders(
      {
        page,
        size,
        estado: 'no_retirado_pendiente_revision',
        codigoOrden: params.codigoOrden,
      },
      signal,
    );
    return {
      ...cashierPage,
      content: cashierPage.content.map(mapCashierOrderToUnclaimed),
    };
  }

  const salesPage = await getCafeteriaSales(
    {
      page,
      size,
      estado: 'no_retirado_pendiente_revision',
      desde: params.desde,
      hasta: params.hasta,
    },
    signal,
  );

  return {
    ...salesPage,
    content: salesPage.content.map((sale) => ({
      ordenId: sale.ordenId,
      compraId: sale.compraId,
      codigoOrden: sale.codigoOrden,
      cafeteriaId: sale.cafeteriaId,
      cafeteriaNombre: sale.cafeteriaNombre,
      estado: sale.estado,
      montoTotal: sale.montoTotal,
      moneda: sale.moneda,
      cantidadItems: sale.cantidadItems,
      pagadoAt: sale.pagadoAt,
      entregadoAt: sale.entregadoAt,
    })),
  };
}

export async function fetchUnclaimedOrderDetail(
  params: {
    role: StaffUnclaimedRole;
    ordenId: string;
    codigoOrden?: string;
  },
  signal?: AbortSignal,
): Promise<UnclaimedOrderDetail | null> {
  if (params.role === 'CAJERO') {
    const trimmedCodigo = params.codigoOrden?.trim();
    if (!trimmedCodigo) {
      const pendingPage = await getCashierOrders(
        {
          page: 0,
          size: 50,
          estado: 'no_retirado_pendiente_revision',
        },
        signal,
      );
      const found = pendingPage.content.find((item) => item.ordenId === params.ordenId);
      return found ? mapCashierOrderToUnclaimed(found) : null;
    }

    const byCodePage = await getCashierOrders(
      {
        page: 0,
        size: 5,
        codigoOrden: trimmedCodigo,
      },
      signal,
    );
    const match =
      byCodePage.content.find((item) => item.ordenId === params.ordenId) ??
      byCodePage.content.find((item) => item.codigoOrden === trimmedCodigo) ??
      null;
    return match ? mapCashierOrderToUnclaimed(match) : null;
  }

  const saleDetail = await getCafeteriaSaleDetail(params.ordenId, signal);
  return {
    ordenId: saleDetail.venta.ordenId,
    compraId: saleDetail.venta.compraId,
    codigoOrden: saleDetail.venta.codigoOrden,
    cafeteriaId: saleDetail.venta.cafeteriaId,
    cafeteriaNombre: saleDetail.venta.cafeteriaNombre,
    estado: saleDetail.venta.estado,
    montoTotal: saleDetail.venta.montoTotal,
    moneda: saleDetail.venta.moneda,
    cantidadItems: saleDetail.items.length,
    items: saleDetail.items,
    pagadoAt: saleDetail.venta.pagadoAt,
    entregadoAt: saleDetail.venta.entregadoAt,
  };
}

export async function submitUnclaimedOrderReview(
  ordenId: string,
  payload: ReviewUnclaimedOrderRequest,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<ReviewUnclaimedOrderResult> {
  const path = `/v1/orders/${encodeURIComponent(ordenId)}/no-retirado/revisar`;
  const raw = await request<Response | ReviewUnclaimedOrderResponse>(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
    signal,
    responseType: 'response',
  });

  if (typeof Response !== 'undefined' && raw instanceof Response) {
    const replayed = raw.headers.get('Idempotency-Replayed')?.trim().toLowerCase() === 'true';
    const data = (await raw.json()) as ReviewUnclaimedOrderResponse;
    return { data, replayed };
  }

  return {
    data: raw as ReviewUnclaimedOrderResponse,
    replayed: false,
  };
}

export async function fetchCafeteriaInventorySnapshot(
  cafeteriaId: string,
  signal: AbortSignal,
): Promise<InventoryOffer[]> {
  const path = `/v1/catalog/cafeterias/${encodeURIComponent(cafeteriaId)}/ofertas?page=0&size=100`;
  const page = await request<{ content: InventoryOffer[] } | InventoryOffer[]>(path, {
    method: 'GET',
    signal,
  });
  return Array.isArray(page) ? page : page.content;
}

export function classifyUnclaimedReviewError(error: unknown): ClassifiedUnclaimedError {
  if (!(error instanceof ApiRequestError)) {
    return {
      kind: 'recoverable_pending',
      message:
        'No se pudo confirmar la respuesta del servidor. Puedes reintentar de forma segura con la misma intención o releer el estado de la orden.',
      code: null,
      status: null,
    };
  }

  if (error.status === null || error.status === 503 || error.code === 'OPERACION_PENDIENTE') {
    return {
      kind: 'recoverable_pending',
      message:
        error.detail ||
        'El reingreso quedó pendiente por disponibilidad temporal de catálogo. Reintenta con la misma clave o sincroniza para verificar si se completó.',
      code: error.code,
      status: error.status,
    };
  }

  if (error.status === 401 || error.status === 403) {
    return {
      kind: 'forbidden',
      message:
        error.detail ||
        'Tu rol o asignación de cafetería no está autorizado para revisar pedidos no retirados.',
      code: error.code,
      status: error.status,
    };
  }

  if (error.status === 404) {
    return {
      kind: 'not_found',
      message:
        error.detail ||
        'No se encontró la orden solicitada dentro de tu cafetería asignada.',
      code: error.code,
      status: error.status,
    };
  }

  if (error.status === 400) {
    return {
      kind: 'validation',
      message:
        error.errors.length > 0
          ? error.errors.map((entry) => entry.message).join(' ')
          : error.detail || 'Las cantidades o decisiones ingresadas no son válidas.',
      code: error.code,
      status: error.status,
    };
  }

  if (
    error.status === 409 &&
    (error.code === 'ESTADO_INVALIDO' ||
      error.code === 'IDEMPOTENCY_IN_PROGRESS' ||
      error.code === 'IDEMPOTENCY_CONFLICT')
  ) {
    return {
      kind: 'concurrent_or_finalized',
      message:
        error.detail ||
        'La orden ya fue revisada o tiene una revisión concurrente. Se releyó su estado actual para evitar duplicar reingresos.',
      code: error.code,
      status: error.status,
    };
  }

  if (error.status === 409) {
    return {
      kind: 'catalog_rejected',
      message: error.detail || 'Catálogo rechazó el reingreso de stock para esta orden.',
      code: error.code,
      status: error.status,
    };
  }

  return {
    kind: 'unknown',
    message: error.detail || 'Ocurrió un error inesperado al registrar la revisión.',
    code: error.code,
    status: error.status,
  };
}
