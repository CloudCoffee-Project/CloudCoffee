import { Link } from 'react-router';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { CashierCafeteriaName } from '../components/cashier/CashierCafeteriaName';
import { PickupValidationPanel } from '../components/cashier/PickupValidationPanel';
import { useAuth } from '../hooks/useAuth';
import { formatSantiagoDateTime } from '../services/cafeteriaSales';
import {
  type CashierOrderMutationResult,
  type ClassifiedCashierOperationError,
  type OrderActionIntent,
  classifyCashierOperationError,
  markOrderReady,
  resolveOrderActionIntent,
} from '../services/cashierOperations';
import { ApiRequestError } from '../services/httpClient';
import {
  CashierOrder,
  CashierOrderPage,
  connectCashierOrdersStream,
  formatOrderStatus,
  getCashierOrders,
  ORDER_STATUS_LABELS,
  OrderRealtimeEvent,
  OrderStatus,
  StreamConnectionState,
} from '../services/cashierOrders';
import './CashierOrdersPage.css';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'success'; pageData: CashierOrderPage };

type OperationNotice = {
  type: 'success' | 'error';
  message: string;
};

function applyUpdatedOrderToPage(
  pageData: CashierOrderPage,
  updatedOrder: CashierOrder,
  activeEstadoFilter: string,
): CashierOrderPage {
  const filteredOut = Boolean(activeEstadoFilter && activeEstadoFilter !== updatedOrder.estado);
  const updatedContent = filteredOut
    ? pageData.content.filter((item) => item.ordenId !== updatedOrder.ordenId)
    : pageData.content.map((item) =>
        item.ordenId === updatedOrder.ordenId ? updatedOrder : item,
      );

  return {
    ...pageData,
    content: updatedContent,
    empty: updatedContent.length === 0,
  };
}

const PAGE_SIZE = 20;

const STATUS_OPTIONS = Object.entries(ORDER_STATUS_LABELS) as Array<[OrderStatus, string]>;

const STREAM_STATE_LABELS: Record<StreamConnectionState, string> = {
  connecting: 'Conectando tiempo real…',
  connected: 'Conectado en tiempo real',
  reconnecting: 'Reconectando tiempo real…',
  disconnected: 'Tiempo real desconectado',
};

export function CashierOrdersPage() {
  const { userId, role, cafeteriaId } = useAuth();
  const [estadoFilter, setEstadoFilter] = useState<string>('');
  const [codigoInput, setCodigoInput] = useState<string>('');
  const [appliedCodigo, setAppliedCodigo] = useState<string>('');
  const [page, setPage] = useState<number>(0);
  const [reloadToken, setReloadToken] = useState<number>(0);
  const [streamState, setStreamState] = useState<StreamConnectionState>('disconnected');
  const [lastSyncMessage, setLastSyncMessage] = useState<string | null>(null);
  const [accessRevoked, setAccessRevoked] = useState<boolean>(false);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [preparingOrderIds, setPreparingOrderIds] = useState<Set<string>>(() => new Set());
  const [prepareErrors, setPrepareErrors] = useState<Record<string, ClassifiedCashierOperationError>>(
    {},
  );
  const [operationNotice, setOperationNotice] = useState<OperationNotice | null>(null);
  const [latestRealtimeEvent, setLatestRealtimeEvent] = useState<OrderRealtimeEvent | null>(null);

  const estadoFilterRef = useRef(estadoFilter);
  estadoFilterRef.current = estadoFilter;

  const stateRef = useRef(state);
  stateRef.current = state;

  const mountedRef = useRef<boolean>(true);
  const activeCafeteriaRef = useRef<string | null>(cafeteriaId);
  activeCafeteriaRef.current = cafeteriaId;
  const preparingOrderIdsRef = useRef<Set<string>>(new Set());
  const prepareIntentsRef = useRef<Map<string, OrderActionIntent>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      preparingOrderIdsRef.current.clear();
      prepareIntentsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    preparingOrderIdsRef.current.clear();
    prepareIntentsRef.current.clear();
    setPreparingOrderIds(new Set());
    setPrepareErrors({});
    setOperationNotice(null);
    setLatestRealtimeEvent(null);
    setAccessRevoked(false);
  }, [cafeteriaId, userId]);

  const handleRevokeAccess = useCallback((message: string) => {
    preparingOrderIdsRef.current.clear();
    prepareIntentsRef.current.clear();
    setPreparingOrderIds(new Set());
    setPrepareErrors({});
    setOperationNotice(null);
    setLatestRealtimeEvent(null);
    setLastSyncMessage(null);
    setAccessRevoked(true);
    setStreamState('disconnected');
    setState({ status: 'error', message });
  }, []);

  const triggerHttpReconcile = useCallback((reason?: string) => {
    if (reason) {
      setLastSyncMessage(reason);
    }
    setReloadToken((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (!cafeteriaId) {
      setAccessRevoked(false);
      setState({
        status: 'error',
        message: 'Tu sesión de cajero no tiene una cafetería asignada.',
      });
      return;
    }

    if (accessRevoked) {
      return;
    }

    const controller = new AbortController();
    setState((prev) => (prev.status === 'success' && reloadToken > 0 ? prev : { status: 'loading' }));

    getCashierOrders(
      {
        page,
        size: PAGE_SIZE,
        estado: estadoFilter || undefined,
        codigoOrden: appliedCodigo || undefined,
      },
      controller.signal,
    )
      .then((pageData) => {
        if (!controller.signal.aborted) {
          setAccessRevoked(false);
          setState({ status: 'success', pageData });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        const message =
          error instanceof ApiRequestError
            ? error.detail
            : 'No fue posible cargar los pedidos de la cafetería.';
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          handleRevokeAccess(message);
          return;
        }
        setAccessRevoked(false);
        setState({ status: 'error', message });
      });

    return () => {
      controller.abort();
    };
  }, [cafeteriaId, accessRevoked, page, estadoFilter, appliedCodigo, reloadToken, handleRevokeAccess]);

  useEffect(() => {
    if (!cafeteriaId || accessRevoked) {
      setStreamState('disconnected');
      return;
    }

    const handleRealtimeEvent = (event: OrderRealtimeEvent) => {
      setLatestRealtimeEvent(event);
      const { ordenId, estado, entregadoAt, version: incomingVersion } = event.payload;
      const eventTimestamp = event.timestamp || event.occurredAt;
      const currentState = stateRef.current;

      if (currentState.status !== 'success') {
        setLastSyncMessage(`Pedido actualizado en tiempo real (${formatOrderStatus(estado)}).`);
        setReloadToken((prev) => prev + 1);
        return;
      }

      const existingIndex = currentState.pageData.content.findIndex(
        (order) => order.ordenId === ordenId,
      );
      if (existingIndex === -1) {
        // Pedido nuevo descubierto por WebSocket: reconciliar por HTTP
        setLastSyncMessage(`Pedido actualizado en tiempo real (${formatOrderStatus(estado)}).`);
        setReloadToken((prev) => prev + 1);
        return;
      }

      const existingOrder = currentState.pageData.content[existingIndex];
      let shouldReconcileByHttp = false;

      if (incomingVersion !== undefined) {
        if (incomingVersion < existingOrder.version) {
          return;
        }
        if (
          incomingVersion === existingOrder.version &&
          event.eventType !== 'order.orden.entregada.v1'
        ) {
          return;
        }
        if (incomingVersion > existingOrder.version + 1) {
          shouldReconcileByHttp = true;
        }
      } else {
        shouldReconcileByHttp = true;
      }

      const currentFilter = estadoFilterRef.current;
      if (currentFilter && currentFilter !== estado) {
        shouldReconcileByHttp = true;
      }

      setLastSyncMessage(`Pedido actualizado en tiempo real (${formatOrderStatus(estado)}).`);

      if (estado !== 'pagado') {
        prepareIntentsRef.current.delete(ordenId);
        setPrepareErrors((prev) => {
          if (!(ordenId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[ordenId];
          return next;
        });
      }

      setState((prev) => {
        if (prev.status !== 'success') {
          return prev;
        }

        let updatedContent: CashierOrder[];
        if (currentFilter && currentFilter !== estado) {
          updatedContent = prev.pageData.content.filter((order) => order.ordenId !== ordenId);
        } else {
          updatedContent = prev.pageData.content.map((order) =>
            order.ordenId === ordenId
              ? {
                  ...order,
                  estado,
                  entregadoAt: entregadoAt !== undefined ? entregadoAt : order.entregadoAt,
                  actualizadoAt: eventTimestamp || order.actualizadoAt,
                  version: incomingVersion ?? order.version,
                }
              : order,
          );
        }

        return {
          status: 'success',
          pageData: {
            ...prev.pageData,
            content: updatedContent,
            empty: updatedContent.length === 0,
          },
        };
      });

      if (shouldReconcileByHttp) {
        // Reconciliar silenciosamente por HTTP ante pedidos nuevos, saltos de versión o cambio de filtro
        setReloadToken((prev) => prev + 1);
      }
    };

    const disconnect = connectCashierOrdersStream({
      cafeteriaId,
      onEvent: handleRealtimeEvent,
      onReconnect: () => {
        triggerHttpReconcile('Conexión restablecida: pedidos reconciliados con el servidor.');
      },
      onConnectionStateChange: setStreamState,
    });

    return () => {
      disconnect();
    };
  }, [cafeteriaId, accessRevoked, triggerHttpReconcile]);

  const handleMarkOrderReady = async (order: CashierOrder) => {
    if (
      accessRevoked ||
      !cafeteriaId ||
      (role && role !== 'CAJERO') ||
      order.estado !== 'pagado' ||
      order.cafeteriaId !== cafeteriaId ||
      preparingOrderIdsRef.current.has(order.ordenId)
    ) {
      return;
    }

    const currentCafeteria = cafeteriaId;
    const intent = resolveOrderActionIntent(
      prepareIntentsRef.current.get(order.ordenId),
      `ready:${order.ordenId}`,
    );
    prepareIntentsRef.current.set(order.ordenId, intent);
    preparingOrderIdsRef.current.add(order.ordenId);
    setPreparingOrderIds(new Set(preparingOrderIdsRef.current));
    setPrepareErrors((prev) => {
      if (!(order.ordenId in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[order.ordenId];
      return next;
    });
    setOperationNotice(null);

    try {
      const mutation = await markOrderReady(order.ordenId, {
        idempotencyKey: intent.idempotencyKey,
      });

      if (!mountedRef.current || activeCafeteriaRef.current !== currentCafeteria) {
        return;
      }

      prepareIntentsRef.current.delete(order.ordenId);
      setState((prev) =>
        prev.status === 'success'
          ? {
              status: 'success',
              pageData: applyUpdatedOrderToPage(
                prev.pageData,
                mutation.order,
                estadoFilterRef.current,
              ),
            }
          : prev,
      );
      setOperationNotice({
        type: 'success',
        message: mutation.replayed
          ? `Orden ${mutation.order.codigoOrden} confirmada como lista (sin duplicar).`
          : `Orden ${mutation.order.codigoOrden} marcada como lista para retiro.`,
      });
      triggerHttpReconcile(`Orden ${mutation.order.codigoOrden} marcada como lista para retiro.`);
    } catch (error: unknown) {
      if (!mountedRef.current || activeCafeteriaRef.current !== currentCafeteria) {
        return;
      }

      const classified = classifyCashierOperationError(error, 'prepare');
      if (classified.shouldInvalidateSession) {
        handleRevokeAccess(classified.message);
        return;
      }

      if (classified.shouldResetDeliveryIntent) {
        prepareIntentsRef.current.delete(order.ordenId);
      }

      if (classified.retryableSameKey) {
        setPrepareErrors((prev) => ({
          ...prev,
          [order.ordenId]: classified,
        }));
      } else {
        setOperationNotice({
          type: 'error',
          message: `${order.codigoOrden}: ${classified.message}`,
        });
      }

      if (classified.shouldRefreshOrders) {
        triggerHttpReconcile('Listado actualizado desde el servidor.');
      }
    } finally {
      preparingOrderIdsRef.current.delete(order.ordenId);
      if (mountedRef.current) {
        setPreparingOrderIds(new Set(preparingOrderIdsRef.current));
      }
    }
  };

  const handleOrderDelivered = useCallback(
    (mutation: CashierOrderMutationResult) => {
      prepareIntentsRef.current.delete(mutation.order.ordenId);
      setPrepareErrors((prev) => {
        if (!(mutation.order.ordenId in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[mutation.order.ordenId];
        return next;
      });
      setState((prev) =>
        prev.status === 'success'
          ? {
              status: 'success',
              pageData: applyUpdatedOrderToPage(
                prev.pageData,
                mutation.order,
                estadoFilterRef.current,
              ),
            }
          : prev,
      );
      setOperationNotice({
        type: 'success',
        message: mutation.replayed
          ? `Entrega idempotente confirmada para la orden ${mutation.order.codigoOrden}.`
          : `Entrega confirmada para la orden ${mutation.order.codigoOrden}.`,
      });
      triggerHttpReconcile(`Entrega confirmada para la orden ${mutation.order.codigoOrden}.`);
    },
    [triggerHttpReconcile],
  );

  const handleValidationRefreshRequired = useCallback(() => {
    setOperationNotice(null);
    triggerHttpReconcile('Actualizando pedidos desde el servidor tras cambio de estado.');
  }, [triggerHttpReconcile]);

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(0);
    setAppliedCodigo(codigoInput.trim());
  };

  const handleClearFilters = () => {
    setEstadoFilter('');
    setCodigoInput('');
    setAppliedCodigo('');
    setPage(0);
  };

  const formatCurrency = (amount: number, currency = 'CLP') =>
    new Intl.NumberFormat('es-CL', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(amount);

  const hasOperationalAccess =
    !accessRevoked && Boolean(cafeteriaId) && (!role || role === 'CAJERO');

  return (
    <section className="cashier-orders-page role-workspace" aria-labelledby="cashier-workspace-title">
      <header className="cashier-orders-header role-banner">
        <div>
          <h1 id="cashier-workspace-title">Panel de Cajero</h1>
          {hasOperationalAccess && cafeteriaId && <CashierCafeteriaName cafeteriaId={cafeteriaId} />}
          <p className="cashier-orders-subtitle">
            Prepara pedidos y confirma su entrega desde un mismo lugar.
          </p>
        </div>
        {hasOperationalAccess && (
          <Link className="role-banner-action" to="/cajero/validar-retiro">Validar QR / código</Link>
        )}
      </header>

      {hasOperationalAccess && (
        <div className="cashier-workspace-tools">
          <nav className="cashier-orders-status-bar" aria-label="Operación de caja">
            <Link className="cashier-sync-button" to="/cajero/no-retirados">Pedidos no retirados</Link>
            <Link className="cashier-sync-button" to="/cajero/inventario">Inventario y stock</Link>
          </nav>
          <div className="cashier-orders-status-bar">
            <span
              className={`cashier-stream-pill cashier-stream-pill--${streamState}`}
              role="status"
              aria-live="polite"
            >
              {STREAM_STATE_LABELS[streamState]}
            </span>
            <button
              type="button"
              className="cashier-sync-button"
              onClick={() => {
                setOperationNotice(null);
                triggerHttpReconcile('Listado sincronizado manualmente.');
              }}
            >
              Sincronizar ahora
            </button>
          </div>
        </div>
      )}

      {hasOperationalAccess && lastSyncMessage && (
        <output className="cashier-sync-banner" aria-live="polite">
          {lastSyncMessage}
        </output>
      )}

      {hasOperationalAccess && operationNotice && (
        <div
          className={`cashier-operation-banner cashier-operation-banner--${operationNotice.type}`}
          role={operationNotice.type === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {operationNotice.message}
        </div>
      )}

      {hasOperationalAccess && cafeteriaId && (
        <PickupValidationPanel
          key={`${userId ?? ''}:${cafeteriaId}`}
          cafeteriaId={cafeteriaId}
          headingLevel="h2"
          latestOrderEvent={latestRealtimeEvent}
          onOrderDelivered={handleOrderDelivered}
          onRefreshRequired={handleValidationRefreshRequired}
          onAccessRevoked={handleRevokeAccess}
        />
      )}

      {hasOperationalAccess && (
        <section className="cashier-filters-card" aria-label="Filtros de pedidos">
          <form className="cashier-filters-form" onSubmit={handleSearchSubmit}>
            <div className="cashier-filter-group">
              <label htmlFor="cashier-estado-filter">Estado del pedido</label>
              <select
                id="cashier-estado-filter"
                value={estadoFilter}
                onChange={(e) => {
                  setEstadoFilter(e.target.value);
                  setPage(0);
                }}
              >
                <option value="">Todos los estados</option>
                {STATUS_OPTIONS.map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="cashier-filter-group">
              <label htmlFor="cashier-codigo-filter">Código de orden</label>
              <input
                id="cashier-codigo-filter"
                type="search"
                maxLength={64}
                placeholder="Ej: ORD-1001"
                value={codigoInput}
                onChange={(e) => setCodigoInput(e.target.value)}
              />
            </div>

            <div className="cashier-filter-actions">
              <button type="submit" className="cashier-btn-primary">
                Filtrar
              </button>
              {(estadoFilter || appliedCodigo || codigoInput) && (
                <button
                  type="button"
                  className="cashier-btn-secondary"
                  onClick={handleClearFilters}
                >
                  Limpiar filtros
                </button>
              )}
            </div>
          </form>
        </section>
      )}

      {!hasOperationalAccess && state.status !== 'error' && (
        <section className="cashier-feedback-card cashier-feedback-card--error" role="alert">
          <h2>Acceso o asignación no autorizada</h2>
          <p>Tu sesión actual no tiene una asignación operativa vigente para esta cafetería.</p>
        </section>
      )}

      {hasOperationalAccess && state.status === 'loading' && (
        <section className="cashier-feedback-card" role="status" aria-live="polite">
          <p>Cargando pedidos de la cafetería…</p>
        </section>
      )}

      {state.status === 'error' && (
        <section className="cashier-feedback-card cashier-feedback-card--error" role="alert">
          <h2>
            {hasOperationalAccess
              ? 'No se pudieron cargar los pedidos'
              : 'Acceso o asignación no autorizada'}
          </h2>
          <p>{state.message}</p>
          {hasOperationalAccess && (
            <button
              type="button"
              className="cashier-btn-primary"
              onClick={() => triggerHttpReconcile()}
            >
              Reintentar
            </button>
          )}
        </section>
      )}

      {hasOperationalAccess && state.status === 'success' && state.pageData.content.length === 0 && (
        <section className="cashier-feedback-card" role="status">
          <h2>Sin pedidos para mostrar</h2>
          <p>No se encontraron pedidos con los criterios seleccionados en esta cafetería.</p>
        </section>
      )}

      {hasOperationalAccess && state.status === 'success' && state.pageData.content.length > 0 && (
        <>
          <section className="cashier-orders-grid" aria-label="Listado de pedidos">
            {state.pageData.content.map((order) => {
              const canMarkReady =
                hasOperationalAccess &&
                order.estado === 'pagado' &&
                order.cafeteriaId === cafeteriaId;
              const isPreparing = preparingOrderIds.has(order.ordenId);
              const prepareError = prepareErrors[order.ordenId];

              return (
                <article key={order.ordenId} className="cashier-order-card">
                  <div className="cashier-order-card__header">
                    <div>
                      <span className="cashier-order-code">{order.codigoOrden}</span>
                      <p className="cashier-order-cafeteria">{order.cafeteriaNombre}</p>
                    </div>
                    <span className={`cashier-order-status cashier-order-status--${order.estado}`}>
                      {formatOrderStatus(order.estado)}
                    </span>
                  </div>

                  <ul className="cashier-order-items" aria-label={`Ítems del pedido ${order.codigoOrden}`}>
                    {order.items.map((item) => (
                      <li key={item.ordenItemId} className="cashier-order-item">
                        <span>
                          <strong>{item.cantidad}x</strong> {item.productoNombre}
                        </span>
                        <span>{formatCurrency(item.subtotal, order.moneda)}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="cashier-order-card__footer">
                    <span className="cashier-order-total-label">Total</span>
                    <strong className="cashier-order-total-value">
                      {formatCurrency(order.montoTotal, order.moneda)}
                    </strong>
                  </div>

                  {order.estado === 'entregado' && order.entregadoAt && (
                    <p className="cashier-order-meta">
                      Entregado: {formatSantiagoDateTime(order.entregadoAt)}
                    </p>
                  )}

                  {canMarkReady && (
                    <div className="cashier-order-card__actions">
                      <button
                        type="button"
                        className="cashier-btn-primary"
                        disabled={isPreparing}
                        onClick={() => void handleMarkOrderReady(order)}
                      >
                        {isPreparing ? 'Marcando listo…' : 'Marcar listo para retiro'}
                      </button>

                      {prepareError && (
                        <div className="cashier-order-inline-error" role="alert">
                          <p>{prepareError.message}</p>
                          {prepareError.retryableSameKey && (
                            <button
                              type="button"
                              className="cashier-btn-secondary"
                              disabled={isPreparing}
                              onClick={() => void handleMarkOrderReady(order)}
                            >
                              Reintentar marcar listo
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {order.estado === 'no_retirado_pendiente_revision' && (
                    <div className="cashier-order-card__actions">
                      <Link
                        className="cashier-btn-primary cashier-order-review-link"
                        to={`/cajero/no-retirados?ordenId=${encodeURIComponent(order.ordenId)}&codigo=${encodeURIComponent(order.codigoOrden)}`}
                      >
                        Revisar ítems no retirados
                      </Link>
                    </div>
                  )}
                </article>
              );
            })}
          </section>

          <nav className="cashier-pagination" aria-label="Paginación de pedidos">
            <button
              type="button"
              className="cashier-btn-secondary"
              disabled={state.pageData.first}
              onClick={() => setPage((prev) => Math.max(0, prev - 1))}
            >
              Anterior
            </button>
            <span className="cashier-pagination-info">
              Página {state.pageData.number + 1} de {Math.max(1, state.pageData.totalPages)} (
              {state.pageData.totalElements} pedidos)
            </span>
            <button
              type="button"
              className="cashier-btn-secondary"
              disabled={state.pageData.last}
              onClick={() => setPage((prev) => prev + 1)}
            >
              Siguiente
            </button>
          </nav>
        </>
      )}
    </section>
  );
}
