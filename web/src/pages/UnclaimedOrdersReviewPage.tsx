import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../hooks/useAuth';
import {
  formatClpAmount,
  formatSantiagoDateTime,
  getDefaultSalesDateRange,
  validateSalesDateRange,
} from '../services/cafeteriaSales';
import { formatOrderStatus } from '../services/cashierOrders';
import { ApiRequestError } from '../services/httpClient';
import type { InventoryOffer } from '../services/inventory';
import {
  classifyUnclaimedReviewError,
  createInitialDecisionDrafts,
  fetchCafeteriaInventorySnapshot,
  fetchUnclaimedOrderDetail,
  type ItemDecisionDraft,
  listPendingUnclaimedOrders,
  mapCashierOrderToUnclaimed,
  resolveUnclaimedIntent,
  type ReviewUnclaimedOrderResult,
  type StaffUnclaimedRole,
  submitUnclaimedOrderReview,
  type UnclaimedOrderDetail,
  type UnclaimedOrderPage,
  type UnclaimedOrderSummary,
  type UnclaimedReviewIntent,
  validateAndBuildUnclaimedPlan,
  type ValidatedUnclaimedPlan,
} from '../services/unclaimedOrders';
import './UnclaimedOrdersReviewPage.css';

type ListLoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; pageData: UnclaimedOrderPage };

type ReviewStep = 'editing' | 'confirming' | 'completed' | 'finalized_externally';

const PAGE_SIZE = 20;

export function UnclaimedOrdersReviewPage() {
  const { role, cafeteriaId, userId } = useAuth();

  if (role !== 'CAJERO' && role !== 'ADMIN_CAFETERIA') {
    return (
      <section className="unclaimed-review-page" role="alert">
        <div className="unclaimed-card">
          <h1>Acceso restringido</h1>
          <p>Solo personal autorizado de cafetería puede revisar pedidos no retirados.</p>
        </div>
      </section>
    );
  }

  const trimmedCafeteriaId = cafeteriaId?.trim() ?? '';
  if (!trimmedCafeteriaId) {
    return (
      <section className="unclaimed-review-page" role="status">
        <div className="unclaimed-card">
          <h1>Personal sin cafetería asignada</h1>
          <p>
            Tu cuenta no tiene una cafetería asignada. No hay pedidos no retirados disponibles para
            revisar.
          </p>
        </div>
      </section>
    );
  }

  return (
    <UnclaimedOrdersWorkspace
      key={`${role}:${userId ?? ''}:${trimmedCafeteriaId}`}
      role={role}
      cafeteriaId={trimmedCafeteriaId}
    />
  );
}

interface UnclaimedOrdersWorkspaceProps {
  role: StaffUnclaimedRole;
  cafeteriaId: string;
}

function UnclaimedOrdersWorkspace({ role, cafeteriaId }: UnclaimedOrdersWorkspaceProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const defaultDates = useMemo(() => getDefaultSalesDateRange(), []);

  const [page, setPage] = useState<number>(0);
  const [codigoInput, setCodigoInput] = useState<string>(searchParams.get('codigo') ?? '');
  const [appliedCodigo, setAppliedCodigo] = useState<string>(
    role === 'CAJERO' ? (searchParams.get('codigo')?.trim() ?? '') : '',
  );
  const [desdeInput, setDesdeInput] = useState<string>(defaultDates.desde);
  const [hastaInput, setHastaInput] = useState<string>(defaultDates.hasta);
  const [appliedDesde, setAppliedDesde] = useState<string>(defaultDates.desde);
  const [appliedHasta, setAppliedHasta] = useState<string>(defaultDates.hasta);
  const [filterValidationError, setFilterValidationError] = useState<string | null>(null);

  const [reloadTick, setReloadTick] = useState<number>(0);
  const [inventoryReloadTick, setInventoryReloadTick] = useState<number>(0);

  const [forbiddenMessage, setForbiddenMessage] = useState<string | null>(null);
  const [listState, setListState] = useState<ListLoadState>({ status: 'loading' });
  const [inventoryOffers, setInventoryOffers] = useState<InventoryOffer[] | null>(null);
  const [inventoryWarning, setInventoryWarning] = useState<string | null>(null);

  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<UnclaimedOrderDetail | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ItemDecisionDraft>>({});
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmedPlan, setConfirmedPlan] = useState<ValidatedUnclaimedPlan | null>(null);
  const [reviewStep, setReviewStep] = useState<ReviewStep>('editing');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [recoverablePendingError, setRecoverablePendingError] = useState<string | null>(null);
  const [concurrentNotice, setConcurrentNotice] = useState<string | null>(null);
  const [partialRefreshWarning, setPartialRefreshWarning] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<ReviewUnclaimedOrderResult | null>(null);

  const intentRef = useRef<UnclaimedReviewIntent | null>(null);
  const submittingRef = useRef<boolean>(false);
  const pendingRequestRef = useRef<AbortController | null>(null);
  const deepLinkHandledRef = useRef<boolean>(false);

  useEffect(() => {
    return () => {
      pendingRequestRef.current?.abort();
    };
  }, []);

  const inventoryByOfferId = useMemo(() => {
    const map = new Map<string, InventoryOffer>();
    if (inventoryOffers) {
      for (const offer of inventoryOffers) {
        map.set(offer.id, offer);
      }
    }
    return map;
  }, [inventoryOffers]);

  const handleRevokedAccess = useCallback((message: string) => {
    pendingRequestRef.current?.abort();
    setForbiddenMessage(message);
    setSelectedDetail(null);
    setInventoryOffers(null);
    setConfirmedPlan(null);
    intentRef.current = null;
  }, []);

  // Carga del listado de órdenes no retiradas pendientes
  useEffect(() => {
    if (forbiddenMessage) {
      return;
    }

    const controller = new AbortController();
    setListState((prev) => (prev.status === 'ready' && reloadTick > 0 ? prev : { status: 'loading' }));

    listPendingUnclaimedOrders(
      {
        role,
        page,
        size: PAGE_SIZE,
        codigoOrden: role === 'CAJERO' ? appliedCodigo || undefined : undefined,
        desde: role === 'ADMIN_CAFETERIA' ? appliedDesde : undefined,
        hasta: role === 'ADMIN_CAFETERIA' ? appliedHasta : undefined,
      },
      controller.signal,
    )
      .then((pageData) => {
        if (controller.signal.aborted) {
          return;
        }
        setListState({ status: 'ready', pageData });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          handleRevokedAccess(
            error.detail ||
              'Tu rol o asignación de cafetería no está autorizado para consultar pedidos no retirados.',
          );
          return;
        }
        const message =
          error instanceof ApiRequestError
            ? error.detail
            : 'No fue posible consultar los pedidos no retirados pendientes.';
        setListState({ status: 'error', message });
      });

    return () => {
      controller.abort();
    };
  }, [
    role,
    page,
    appliedCodigo,
    appliedDesde,
    appliedHasta,
    reloadTick,
    forbiddenMessage,
    handleRevokedAccess,
  ]);

  // Carga paralela de snapshot de inventario de la cafetería
  useEffect(() => {
    if (forbiddenMessage) {
      return;
    }

    const controller = new AbortController();
    setInventoryWarning(null);

    fetchCafeteriaInventorySnapshot(cafeteriaId, controller.signal)
      .then((offers) => {
        if (!controller.signal.aborted) {
          setInventoryOffers(offers);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          handleRevokedAccess(
            error.detail || 'Tu asignación para esta cafetería ya no se encuentra vigente.',
          );
          return;
        }
        setInventoryWarning(
          error instanceof ApiRequestError
            ? `No se pudo leer el inventario actual (${error.detail}). Puedes revisar el pedido y reintentar la lectura de stock.`
            : 'No se pudo consultar el inventario actual de la cafetería. Puedes reintentar la sincronización.',
        );
      });

    return () => {
      controller.abort();
    };
  }, [cafeteriaId, inventoryReloadTick, forbiddenMessage, handleRevokedAccess]);

  const initializeDetailView = useCallback((detail: UnclaimedOrderDetail) => {
    intentRef.current = null;
    setSelectedDetail(detail);
    setDrafts(createInitialDecisionDrafts(detail.items, 'REINGRESAR'));
    setItemErrors({});
    setFormError(null);
    setConfirmedPlan(null);
    setRecoverablePendingError(null);
    setConcurrentNotice(null);
    setPartialRefreshWarning(null);
    setCompletedResult(null);
    setDetailError(null);
    setReviewStep(
      detail.estado === 'no_retirado_pendiente_revision' ? 'editing' : 'finalized_externally',
    );
  }, []);

  const openOrderForReview = useCallback(
    async (summary: UnclaimedOrderSummary) => {
      if (submittingRef.current) {
        return;
      }

      if (summary.items && summary.items.length > 0) {
        initializeDetailView({
          ...summary,
          items: summary.items,
        });
        return;
      }

      setDetailLoading(true);
      setDetailError(null);
      const controller = new AbortController();
      try {
        const detail = await fetchUnclaimedOrderDetail(
          {
            role,
            ordenId: summary.ordenId,
            codigoOrden: summary.codigoOrden,
          },
          controller.signal,
        );
        if (controller.signal.aborted) {
          return;
        }
        if (!detail) {
          setDetailError('No se encontró el detalle de la orden seleccionada.');
          return;
        }
        initializeDetailView(detail);
      } catch (error: unknown) {
        if (controller.signal.aborted) {
          return;
        }
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          handleRevokedAccess(
            error.detail || 'Tu asignación para esta cafetería ya no se encuentra vigente.',
          );
          return;
        }
        setDetailError(
          error instanceof ApiRequestError
            ? error.detail
            : 'No fue posible cargar los productos de la orden.',
        );
      } finally {
        if (!controller.signal.aborted) {
          setDetailLoading(false);
        }
      }
    },
    [role, initializeDetailView, handleRevokedAccess],
  );

  // Abrir automáticamente si viene ?ordenId=... desde el panel de cajero o ventas
  useEffect(() => {
    if (deepLinkHandledRef.current || forbiddenMessage || listState.status !== 'ready') {
      return;
    }
    const targetOrdenId = searchParams.get('ordenId')?.trim();
    const targetCodigo = searchParams.get('codigo')?.trim();
    if (!targetOrdenId) {
      deepLinkHandledRef.current = true;
      return;
    }

    deepLinkHandledRef.current = true;
    const inPage = listState.pageData.content.find((item) => item.ordenId === targetOrdenId);
    if (inPage) {
      void openOrderForReview(inPage);
      return;
    }

    void openOrderForReview({
      ordenId: targetOrdenId,
      compraId: '',
      codigoOrden: targetCodigo ?? '',
      cafeteriaId,
      cafeteriaNombre: '',
      estado: 'no_retirado_pendiente_revision',
      montoTotal: 0,
      moneda: 'CLP',
      cantidadItems: 0,
    });
  }, [searchParams, forbiddenMessage, listState, cafeteriaId, openOrderForReview]);

  const refreshOrderListAndInventory = useCallback(async (): Promise<{
    listOk: boolean;
    inventoryOk: boolean;
  }> => {
    const controller = new AbortController();
    const [listResult, invResult] = await Promise.allSettled([
      listPendingUnclaimedOrders(
        {
          role,
          page,
          size: PAGE_SIZE,
          codigoOrden: role === 'CAJERO' ? appliedCodigo || undefined : undefined,
          desde: role === 'ADMIN_CAFETERIA' ? appliedDesde : undefined,
          hasta: role === 'ADMIN_CAFETERIA' ? appliedHasta : undefined,
        },
        controller.signal,
      ),
      fetchCafeteriaInventorySnapshot(cafeteriaId, controller.signal),
    ]);

    if (listResult.status === 'fulfilled') {
      setListState({ status: 'ready', pageData: listResult.value });
    } else if (
      listResult.reason instanceof ApiRequestError &&
      (listResult.reason.status === 401 || listResult.reason.status === 403)
    ) {
      handleRevokedAccess(listResult.reason.detail);
      return { listOk: false, inventoryOk: false };
    }

    if (invResult.status === 'fulfilled') {
      setInventoryOffers(invResult.value);
      setInventoryWarning(null);
    } else if (
      invResult.reason instanceof ApiRequestError &&
      (invResult.reason.status === 401 || invResult.reason.status === 403)
    ) {
      handleRevokedAccess(invResult.reason.detail);
      return { listOk: false, inventoryOk: false };
    }

    return {
      listOk: listResult.status === 'fulfilled',
      inventoryOk: invResult.status === 'fulfilled',
    };
  }, [role, page, appliedCodigo, appliedDesde, appliedHasta, cafeteriaId, handleRevokedAccess]);

  const rereadOrderAndInventory = useCallback(
    async (target: UnclaimedOrderDetail, reasonMessage?: string) => {
      const controller = new AbortController();
      const [detailOutcome, syncOutcome] = await Promise.allSettled([
        fetchUnclaimedOrderDetail(
          {
            role,
            ordenId: target.ordenId,
            codigoOrden: target.codigoOrden,
          },
          controller.signal,
        ),
        refreshOrderListAndInventory(),
      ]);

      const syncOk =
        syncOutcome.status === 'fulfilled' &&
        syncOutcome.value.listOk &&
        syncOutcome.value.inventoryOk;

      if (detailOutcome.status === 'fulfilled' && detailOutcome.value) {
        const refreshedOrder = detailOutcome.value;
        setSelectedDetail(refreshedOrder);

        if (refreshedOrder.estado !== 'no_retirado_pendiente_revision') {
          setRecoverablePendingError(null);
          setReviewStep('finalized_externally');
          setConcurrentNotice(
            reasonMessage ||
              `La orden ${refreshedOrder.codigoOrden} ya figura en estado "${formatOrderStatus(refreshedOrder.estado)}". Se releyó la orden y el inventario sin duplicar reingresos.`,
          );
          if (!syncOk) {
            setPartialRefreshWarning(
              'Se releyó la orden, pero falló parcialmente la actualización del listado o inventario.',
            );
          } else {
            setPartialRefreshWarning(null);
          }
          return;
        }

        if (reasonMessage) {
          setRecoverablePendingError(
            `${reasonMessage} La orden continúa pendiente de revisión; puedes reintentar con la misma clave.`,
          );
        }
      } else if (detailOutcome.status === 'fulfilled' && detailOutcome.value === null) {
        setSelectedDetail({
          ...target,
          estado: 'no_retirado_final',
        });
        setRecoverablePendingError(null);
        setReviewStep('finalized_externally');
        setConcurrentNotice(
          reasonMessage ||
            `La orden ${target.codigoOrden} ya no se encuentra pendiente de revisión. Se actualizaron el listado y el inventario sin duplicar reingresos.`,
        );
        if (!syncOk) {
          setPartialRefreshWarning(
            'Se verificó el cierre de la orden, pero falló parcialmente la actualización del listado o inventario.',
          );
        } else {
          setPartialRefreshWarning(null);
        }
      } else {
        if (
          detailOutcome.status === 'rejected' &&
          detailOutcome.reason instanceof ApiRequestError &&
          (detailOutcome.reason.status === 401 || detailOutcome.reason.status === 403)
        ) {
          handleRevokedAccess(detailOutcome.reason.detail);
          return;
        }
        setConcurrentNotice(
          reasonMessage ||
            'Se solicitó releer la orden y el inventario tras detectar un cambio concurrente.',
        );
        if (!syncOk) {
          setPartialRefreshWarning(
            'No fue posible completar toda la relectura del listado o inventario. Puedes volver a sincronizar.',
          );
        }
      }
    },
    [role, refreshOrderListAndInventory, handleRevokedAccess],
  );

  const handleDraftChange = (
    ordenItemId: string,
    field: keyof ItemDecisionDraft,
    value: string,
  ) => {
    setDrafts((prev) => ({
      ...prev,
      [ordenItemId]: {
        ...(prev[ordenItemId] ?? { reingresar: '0', descartar: '0' }),
        [field]: value,
      },
    }));
    setItemErrors((prev) => {
      if (!(ordenItemId in prev)) {
        return prev;
      }
      const copy = { ...prev };
      delete copy[ordenItemId];
      return copy;
    });
    setFormError(null);
  };

  const handlePresetItem = (
    ordenItemId: string,
    cantidad: number,
    mode: 'REINGRESAR' | 'DESCARTAR',
  ) => {
    setDrafts((prev) => ({
      ...prev,
      [ordenItemId]:
        mode === 'REINGRESAR'
          ? { reingresar: String(cantidad), descartar: '0' }
          : { reingresar: '0', descartar: String(cantidad) },
    }));
    setItemErrors((prev) => {
      const copy = { ...prev };
      delete copy[ordenItemId];
      return copy;
    });
    setFormError(null);
  };

  const handlePresetAll = (mode: 'REINGRESAR' | 'DESCARTAR') => {
    if (!selectedDetail) {
      return;
    }
    setDrafts(createInitialDecisionDrafts(selectedDetail.items, mode));
    setItemErrors({});
    setFormError(null);
  };

  const handleProceedToConfirmation = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedDetail) {
      return;
    }

    const plan = validateAndBuildUnclaimedPlan(
      selectedDetail.ordenId,
      selectedDetail.items,
      drafts,
    );

    if (!plan.valid || !plan.signature) {
      setItemErrors(plan.itemErrors);
      setFormError(plan.formError);
      return;
    }

    intentRef.current = resolveUnclaimedIntent(
      intentRef.current,
      selectedDetail.ordenId,
      plan.signature,
    );
    setItemErrors({});
    setFormError(null);
    setRecoverablePendingError(null);
    setConcurrentNotice(null);
    setConfirmedPlan(plan);
    setReviewStep('confirming');
  };

  const handleSubmitConfirmedReview = async () => {
    if (
      submittingRef.current ||
      !selectedDetail ||
      !confirmedPlan ||
      !confirmedPlan.payload ||
      !confirmedPlan.signature
    ) {
      return;
    }

    const activeIntent = resolveUnclaimedIntent(
      intentRef.current,
      selectedDetail.ordenId,
      confirmedPlan.signature,
    );
    intentRef.current = activeIntent;

    const controller = new AbortController();
    pendingRequestRef.current = controller;
    submittingRef.current = true;
    setSubmitting(true);
    setFormError(null);
    setPartialRefreshWarning(null);

    try {
      const result = await submitUnclaimedOrderReview(
        selectedDetail.ordenId,
        confirmedPlan.payload,
        activeIntent.key,
        controller.signal,
      );

      if (controller.signal.aborted) {
        return;
      }

      const updatedOrder = mapCashierOrderToUnclaimed(result.data.orden);
      setSelectedDetail(updatedOrder);
      setCompletedResult(result);
      setRecoverablePendingError(null);
      setConcurrentNotice(null);
      setReviewStep('completed');

      const syncStatus = await refreshOrderListAndInventory();
      if (!syncStatus.listOk || !syncStatus.inventoryOk) {
        setPartialRefreshWarning(
          'La revisión se completó en el servidor, pero falló parcialmente la actualización del listado o del inventario. Usa "Sincronizar orden e inventario" para releer sin reenviar la revisión.',
        );
      }
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        return;
      }

      const classified = classifyUnclaimedReviewError(error);

      if (classified.kind === 'forbidden') {
        handleRevokedAccess(classified.message);
        return;
      }

      if (classified.kind === 'recoverable_pending') {
        setRecoverablePendingError(classified.message);
        return;
      }

      if (classified.kind === 'concurrent_or_finalized') {
        if (classified.code === 'IDEMPOTENCY_CONFLICT') {
          intentRef.current = null;
        }
        await rereadOrderAndInventory(selectedDetail, classified.message);
        return;
      }

      if (classified.kind === 'not_found') {
        setSelectedDetail(null);
        setConfirmedPlan(null);
        intentRef.current = null;
        setDetailError(classified.message);
        await refreshOrderListAndInventory();
        return;
      }

      if (classified.kind === 'validation') {
        intentRef.current = null;
        setRecoverablePendingError(null);
        setFormError(classified.message);
        setReviewStep('editing');
        return;
      }

      // catalog_rejected u otro error definitivo: refrescar orden e inventario
      intentRef.current = null;
      setRecoverablePendingError(null);
      setFormError(classified.message);
      await refreshOrderListAndInventory();
    } finally {
      pendingRequestRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleFilterSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (role === 'CAJERO') {
      const trimmed = codigoInput.trim();
      setPage(0);
      setAppliedCodigo(trimmed);
      const nextParams = new URLSearchParams();
      if (trimmed) {
        nextParams.set('codigo', trimmed);
      }
      setSearchParams(nextParams, { replace: true });
      return;
    }

    const rangeError = validateSalesDateRange(desdeInput, hastaInput);
    if (rangeError) {
      setFilterValidationError(rangeError);
      return;
    }

    setFilterValidationError(null);
    setPage(0);
    setAppliedDesde(desdeInput.trim());
    setAppliedHasta(hastaInput.trim());
  };

  const handleResetFilters = () => {
    setFilterValidationError(null);
    setPage(0);
    if (role === 'CAJERO') {
      setCodigoInput('');
      setAppliedCodigo('');
      setSearchParams(new URLSearchParams(), { replace: true });
      return;
    }
    const fresh = getDefaultSalesDateRange();
    setDesdeInput(fresh.desde);
    setHastaInput(fresh.hasta);
    setAppliedDesde(fresh.desde);
    setAppliedHasta(fresh.hasta);
  };

  const handleManualSync = () => {
    setPartialRefreshWarning(null);
    setReloadTick((prev) => prev + 1);
    setInventoryReloadTick((prev) => prev + 1);
  };

  if (forbiddenMessage) {
    return (
      <section
        className={role === 'CAJERO' ? 'unclaimed-review-page' : 'unclaimed-review-embedded'}
        role="alert"
      >
        <div className="unclaimed-card">
          <h2>Asignación o permiso no autorizado</h2>
          <p>{forbiddenMessage}</p>
          <p>Se ocultaron los pedidos e inventario de la cafetería para proteger el aislamiento.</p>
          <div className="unclaimed-actions-row">
            <button
              type="button"
              className="unclaimed-btn-primary"
              onClick={() => {
                setForbiddenMessage(null);
                setReloadTick((prev) => prev + 1);
                setInventoryReloadTick((prev) => prev + 1);
              }}
            >
              Revalidar acceso
            </button>
          </div>
        </div>
      </section>
    );
  }

  const WrapperTag = role === 'CAJERO' ? 'main' : 'div';
  const wrapperClass =
    role === 'CAJERO' ? 'unclaimed-review-page' : 'unclaimed-review-embedded';

  return (
    <WrapperTag className={wrapperClass}>
      <header className="unclaimed-review-header">
        <div>
          {role === 'CAJERO' && (
            <span className="unclaimed-review-badge">Operación de Cafetería</span>
          )}
          {role === 'CAJERO' ? (
            <h1>Revisión de pedidos no retirados</h1>
          ) : (
            <h2>Revisión de pedidos no retirados</h2>
          )}
          <p className="unclaimed-review-subtitle">
            Resuelve el reingreso al inventario o el descarte por producto y cantidad para órdenes
            cuyo plazo de retiro venció en tu cafetería asignada.
          </p>
        </div>

        <div className="unclaimed-header-actions">
          {role === 'CAJERO' ? (
            <>
              <Link className="unclaimed-btn-secondary" to="/cajero">
                Volver al panel de cajero
              </Link>
              <Link className="unclaimed-btn-secondary" to="/cajero/inventario">
                Inventario y stock
              </Link>
            </>
          ) : (
            <Link className="unclaimed-btn-secondary" to="/admin/inventario">
              Ver inventario y stock
            </Link>
          )}
          <button
            type="button"
            className="unclaimed-btn-secondary"
            disabled={submitting}
            onClick={handleManualSync}
          >
            Sincronizar orden e inventario
          </button>
        </div>
      </header>

      {inventoryWarning && (
        <div className="unclaimed-banner unclaimed-banner--warning" role="status">
          <span>{inventoryWarning}</span>
          <button
            type="button"
            className="unclaimed-btn-secondary"
            onClick={() => setInventoryReloadTick((prev) => prev + 1)}
          >
            Reintentar inventario
          </button>
        </div>
      )}

      {partialRefreshWarning && (
        <div className="unclaimed-banner unclaimed-banner--warning" role="alert">
          <span>{partialRefreshWarning}</span>
          <button type="button" className="unclaimed-btn-secondary" onClick={handleManualSync}>
            Sincronizar orden e inventario
          </button>
        </div>
      )}

      {detailError && (
        <div className="unclaimed-banner unclaimed-banner--error" role="alert">
          <span>{detailError}</span>
        </div>
      )}

      {detailLoading && (
        <section className="unclaimed-card" role="status" aria-live="polite">
          <p>Cargando productos y cantidades de la orden…</p>
        </section>
      )}

      {selectedDetail && (
        <section
          className={`unclaimed-card${
            reviewStep === 'confirming'
              ? ' unclaimed-card--confirm'
              : reviewStep === 'completed'
                ? ' unclaimed-card--completed'
                : ''
          }`}
          aria-labelledby="unclaimed-detail-heading"
        >
          <div className="unclaimed-detail-header">
            <div>
              <div className="unclaimed-order-title">
                <h2 id="unclaimed-detail-heading" style={{ margin: 0 }}>
                  Detalle de orden {selectedDetail.codigoOrden}
                </h2>
                <span
                  className={`unclaimed-status-pill ${
                    selectedDetail.estado === 'no_retirado_pendiente_revision'
                      ? 'unclaimed-status-pill--pending'
                      : 'unclaimed-status-pill--final'
                  }`}
                >
                  {formatOrderStatus(selectedDetail.estado)}
                </span>
              </div>
              <p className="unclaimed-review-subtitle">
                {selectedDetail.cafeteriaNombre ? `${selectedDetail.cafeteriaNombre} · ` : ''}
                Total histórico:{' '}
                <strong>{formatClpAmount(selectedDetail.montoTotal)}</strong>
                {selectedDetail.retiroHasta
                  ? ` · Retiro venció: ${formatSantiagoDateTime(selectedDetail.retiroHasta)}`
                  : selectedDetail.pagadoAt
                    ? ` · Pago: ${formatSantiagoDateTime(selectedDetail.pagadoAt)}`
                    : ''}
              </p>
            </div>

            <button
              type="button"
              className="unclaimed-btn-secondary"
              disabled={submitting || Boolean(recoverablePendingError)}
              onClick={() => {
                setSelectedDetail(null);
                setConfirmedPlan(null);
                setRecoverablePendingError(null);
                setConcurrentNotice(null);
                intentRef.current = null;
              }}
            >
              Cerrar detalle
            </button>
          </div>

          {reviewStep === 'editing' && (
            <form onSubmit={handleProceedToConfirmation} noValidate>
              <div className="unclaimed-detail-header" style={{ borderBottom: 'none', paddingBottom: 0 }}>
                <p style={{ margin: 0 }}>
                  Asigna para cada producto cuántas unidades se <strong>reingresan</strong> al stock
                  vendible y cuántas se <strong>descartan</strong>. La suma por ítem debe coincidir
                  con la cantidad original.
                </p>
                <div className="unclaimed-bulk-actions">
                  <button
                    type="button"
                    className="unclaimed-btn-chip"
                    onClick={() => handlePresetAll('REINGRESAR')}
                  >
                    Reingresar todo el pedido
                  </button>
                  <button
                    type="button"
                    className="unclaimed-btn-chip"
                    onClick={() => handlePresetAll('DESCARTAR')}
                  >
                    Descartar todo el pedido
                  </button>
                </div>
              </div>

              {formError && (
                <div
                  className="unclaimed-banner unclaimed-banner--error"
                  role="alert"
                  style={{ marginTop: '0.85rem' }}
                >
                  <span>{formError}</span>
                </div>
              )}

              <div className="unclaimed-items-list" style={{ marginTop: '1rem' }}>
                {selectedDetail.items.map((item) => {
                  const draft = drafts[item.ordenItemId] ?? { reingresar: '0', descartar: '0' };
                  const offer = inventoryByOfferId.get(item.ofertaId);
                  const fieldError = itemErrors[item.ordenItemId];
                  const parsedReingresar = Number.parseInt(draft.reingresar, 10);
                  const parsedDescartar = Number.parseInt(draft.descartar, 10);
                  const currentSum =
                    (Number.isNaN(parsedReingresar) ? 0 : parsedReingresar) +
                    (Number.isNaN(parsedDescartar) ? 0 : parsedDescartar);

                  return (
                    <article
                      key={item.ordenItemId}
                      className={`unclaimed-item-card${fieldError ? ' unclaimed-item-card--invalid' : ''}`}
                    >
                      <div className="unclaimed-item-top">
                        <div>
                          <strong>{item.productoNombre}</strong>
                          <p style={{ margin: '0.2rem 0 0', fontSize: '0.9rem', color: '#5e4b42' }}>
                            Cantidad original: <strong>{item.cantidad}</strong> · Precio histórico:{' '}
                            {formatClpAmount(item.precioUnitario)} · Subtotal:{' '}
                            {formatClpAmount(item.subtotal)}
                          </p>
                        </div>
                        <span style={{ fontSize: '0.86rem', color: '#4b5563' }}>
                          Stock actual en cafetería:{' '}
                          <strong>
                            {offer !== undefined ? `${offer.stock} disponibles` : 'Sin lectura'}
                          </strong>
                        </span>
                      </div>

                      <div className="unclaimed-item-controls">
                        <label className="unclaimed-qty-label">
                          Unidades a reingresar
                          <input
                            type="number"
                            min={0}
                            max={item.cantidad}
                            step={1}
                            aria-label={`Cantidad a reingresar de ${item.productoNombre}`}
                            aria-invalid={Boolean(fieldError)}
                            value={draft.reingresar}
                            onChange={(e) =>
                              handleDraftChange(item.ordenItemId, 'reingresar', e.target.value)
                            }
                          />
                        </label>

                        <label className="unclaimed-qty-label">
                          Unidades a descartar
                          <input
                            type="number"
                            min={0}
                            max={item.cantidad}
                            step={1}
                            aria-label={`Cantidad a descartar de ${item.productoNombre}`}
                            aria-invalid={Boolean(fieldError)}
                            value={draft.descartar}
                            onChange={(e) =>
                              handleDraftChange(item.ordenItemId, 'descartar', e.target.value)
                            }
                          />
                        </label>

                        <div className="unclaimed-qty-presets">
                          <button
                            type="button"
                            className="unclaimed-btn-chip"
                            aria-label={`Todo a reingreso en ${item.productoNombre}`}
                            onClick={() =>
                              handlePresetItem(item.ordenItemId, item.cantidad, 'REINGRESAR')
                            }
                          >
                            Todo reingreso
                          </button>
                          <button
                            type="button"
                            className="unclaimed-btn-chip"
                            aria-label={`Todo a descarte en ${item.productoNombre}`}
                            onClick={() =>
                              handlePresetItem(item.ordenItemId, item.cantidad, 'DESCARTAR')
                            }
                          >
                            Todo descarte
                          </button>
                          <span style={{ fontSize: '0.84rem', color: '#5e4b42' }}>
                            Asignadas: <strong>{currentSum}</strong> / {item.cantidad}
                          </span>
                        </div>
                      </div>

                      {fieldError && (
                        <p className="unclaimed-field-error" role="alert">
                          {fieldError}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>

              <div className="unclaimed-actions-row" style={{ marginTop: '1.15rem' }}>
                <button type="submit" className="unclaimed-btn-primary">
                  Revisar resumen y confirmar
                </button>
              </div>
            </form>
          )}

          {reviewStep === 'confirming' && confirmedPlan && (
            <div aria-labelledby="unclaimed-confirm-heading">
              <h3 id="unclaimed-confirm-heading" style={{ marginTop: 0 }}>
                Resumen de confirmación antes de enviar
              </h3>

              <div className="unclaimed-kpis">
                <div className="unclaimed-kpi">
                  <span>Unidades originales</span>
                  <strong>{confirmedPlan.totalOriginal}</strong>
                </div>
                <div className="unclaimed-kpi">
                  <span>Unidades a reingresar al stock</span>
                  <strong>{confirmedPlan.totalReingresar}</strong>
                </div>
                <div className="unclaimed-kpi">
                  <span>Unidades a descartar</span>
                  <strong>{confirmedPlan.totalDescartar}</strong>
                </div>
              </div>

              <div style={{ overflowX: 'auto', marginTop: '1rem' }}>
                <table className="unclaimed-summary-table" aria-label="Resumen por ítem a confirmar">
                  <thead>
                    <tr>
                      <th scope="col">Producto</th>
                      <th scope="col">Original</th>
                      <th scope="col">Reingresar</th>
                      <th scope="col">Descartar</th>
                      <th scope="col">Stock en catálogo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {confirmedPlan.summaryLines.map((line) => {
                      const offer = inventoryByOfferId.get(line.ofertaId);
                      return (
                        <tr key={line.ordenItemId}>
                          <td>
                            <strong>{line.productoNombre}</strong>
                          </td>
                          <td>{line.cantidadOriginal}</td>
                          <td>{line.reingresar}</td>
                          <td>{line.descartar}</td>
                          <td>
                            {offer !== undefined
                              ? `${offer.stock} → ${offer.stock + line.reingresar} disponibles`
                              : line.reingresar > 0
                                ? `+${line.reingresar} al confirmar`
                                : 'Sin cambio'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <p style={{ fontSize: '0.9rem', color: '#5e4b42', marginTop: '0.85rem' }}>
                Al confirmar, la orden pasará a estado <strong>No retirado (final)</strong> sin
                generar reembolso automático.
              </p>

              {formError && (
                <div
                  className="unclaimed-banner unclaimed-banner--error"
                  role="alert"
                  style={{ marginBottom: '0.85rem' }}
                >
                  <span>{formError}</span>
                </div>
              )}

              {recoverablePendingError && (
                <div
                  className="unclaimed-banner unclaimed-banner--warning"
                  role="alert"
                  style={{ marginBottom: '0.85rem' }}
                >
                  <div>
                    <strong>Fallo parcial o respuesta pendiente recuperable:</strong>{' '}
                    {recoverablePendingError}
                  </div>
                </div>
              )}

              <div className="unclaimed-actions-row">
                <button
                  type="button"
                  className="unclaimed-btn-primary"
                  disabled={submitting}
                  onClick={() => void handleSubmitConfirmedReview()}
                >
                  {submitting
                    ? 'Enviando revisión…'
                    : recoverablePendingError
                      ? 'Reintentar con la misma clave'
                      : 'Confirmar y enviar revisión'}
                </button>

                {recoverablePendingError ? (
                  <button
                    type="button"
                    className="unclaimed-btn-secondary"
                    disabled={submitting}
                    onClick={() => void rereadOrderAndInventory(selectedDetail)}
                  >
                    Releer orden e inventario
                  </button>
                ) : (
                  <button
                    type="button"
                    className="unclaimed-btn-secondary"
                    disabled={submitting}
                    onClick={() => setReviewStep('editing')}
                  >
                    Editar decisiones
                  </button>
                )}
              </div>
            </div>
          )}

          {reviewStep === 'completed' && completedResult && (
            <div>
              <div className="unclaimed-banner unclaimed-banner--success" role="status">
                <div>
                  <strong>
                    Revisión registrada para {completedResult.data.orden.codigoOrden}.
                  </strong>{' '}
                  Estado actual: <strong>{formatOrderStatus(completedResult.data.orden.estado)}</strong>.
                  {completedResult.replayed && (
                    <span>
                      {' '}
                      (Respuesta recuperada de una intención previa ya aplicada; no se duplicó el
                      reingreso de stock).
                    </span>
                  )}
                </div>
              </div>

              <div style={{ overflowX: 'auto', marginTop: '1rem' }}>
                <table
                  className="unclaimed-summary-table"
                  aria-label="Resultado aplicado de revisión e inventario"
                >
                  <thead>
                    <tr>
                      <th scope="col">Producto</th>
                      <th scope="col">Decisión aplicada</th>
                      <th scope="col">Cantidad</th>
                      <th scope="col">Reingreso aplicado</th>
                      <th scope="col">Stock actualizado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {completedResult.data.items.map((decisionItem) => {
                      const orderItem = selectedDetail.items.find(
                        (i) => i.ordenItemId === decisionItem.ordenItemId,
                      );
                      const offer = inventoryByOfferId.get(decisionItem.ofertaId);
                      return (
                        <tr key={`${decisionItem.ordenItemId}:${decisionItem.decision}`}>
                          <td>{orderItem?.productoNombre ?? decisionItem.productoId}</td>
                          <td>
                            {decisionItem.decision === 'REINGRESAR' ? 'Reingreso' : 'Descarte'}
                          </td>
                          <td>{decisionItem.cantidad}</td>
                          <td>{decisionItem.reingresado ? 'Sí' : 'No'}</td>
                          <td>
                            {offer !== undefined
                              ? `${offer.stock} disponibles`
                              : 'Pendiente lectura'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {reviewStep === 'finalized_externally' && (
            <div>
              <div className="unclaimed-banner unclaimed-banner--info" role="status">
                <div>
                  <strong>Orden ya revisada o cerrada:</strong>{' '}
                  {concurrentNotice ??
                    `Esta orden se encuentra en estado "${formatOrderStatus(selectedDetail.estado)}" y no admite una nueva revisión ni reingreso adicional.`}
                </div>
              </div>

              <div style={{ overflowX: 'auto', marginTop: '1rem' }}>
                <table
                  className="unclaimed-summary-table"
                  aria-label="Productos de la orden releída"
                >
                  <thead>
                    <tr>
                      <th scope="col">Producto</th>
                      <th scope="col">Cantidad original</th>
                      <th scope="col">Stock actual en cafetería</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedDetail.items.map((item) => {
                      const offer = inventoryByOfferId.get(item.ofertaId);
                      return (
                        <tr key={item.ordenItemId}>
                          <td>{item.productoNombre}</td>
                          <td>{item.cantidad}</td>
                          <td>
                            {offer !== undefined
                              ? `${offer.stock} disponibles`
                              : 'Pendiente lectura'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      <section className="unclaimed-card" aria-label="Filtro de pedidos no retirados">
        <form className="unclaimed-filters-form" onSubmit={handleFilterSubmit} noValidate>
          {role === 'CAJERO' ? (
            <div className="unclaimed-filter-field">
              <label htmlFor="unclaimed-codigo-filter">Buscar por código de orden</label>
              <input
                id="unclaimed-codigo-filter"
                type="search"
                maxLength={64}
                placeholder="Ej: CC-000101"
                value={codigoInput}
                onChange={(e) => setCodigoInput(e.target.value)}
              />
            </div>
          ) : (
            <>
              <div className="unclaimed-filter-field">
                <label htmlFor="unclaimed-desde-filter">Desde (fecha de pago)</label>
                <input
                  id="unclaimed-desde-filter"
                  type="date"
                  value={desdeInput}
                  onChange={(e) => setDesdeInput(e.target.value)}
                />
              </div>
              <div className="unclaimed-filter-field">
                <label htmlFor="unclaimed-hasta-filter">Hasta (fecha de pago)</label>
                <input
                  id="unclaimed-hasta-filter"
                  type="date"
                  value={hastaInput}
                  onChange={(e) => setHastaInput(e.target.value)}
                />
              </div>
            </>
          )}

          <div className="unclaimed-actions-row">
            <button type="submit" className="unclaimed-btn-primary">
              Filtrar pendientes
            </button>
            <button type="button" className="unclaimed-btn-secondary" onClick={handleResetFilters}>
              Restablecer
            </button>
          </div>
        </form>

        {filterValidationError && (
          <p className="unclaimed-field-error" role="alert">
            {filterValidationError}
          </p>
        )}
      </section>

      <section className="unclaimed-card" aria-labelledby="unclaimed-list-heading">
        <h2 id="unclaimed-list-heading" style={{ margin: 0 }}>
          Pedidos no retirados pendientes de revisión
        </h2>

        {listState.status === 'loading' && (
          <p role="status">Consultando pedidos no retirados pendientes…</p>
        )}

        {listState.status === 'error' && (
          <div className="unclaimed-banner unclaimed-banner--error" role="alert">
            <span>{listState.message}</span>
            <button
              type="button"
              className="unclaimed-btn-primary"
              onClick={() => setReloadTick((prev) => prev + 1)}
            >
              Reintentar listado
            </button>
          </div>
        )}

        {listState.status === 'ready' && listState.pageData.content.length === 0 && (
          <p role="status">
            No hay pedidos no retirados pendientes de revisión para los criterios seleccionados en
            tu cafetería.
          </p>
        )}

        {listState.status === 'ready' && listState.pageData.content.length > 0 && (
          <>
            <ul className="unclaimed-orders-list" aria-label="Órdenes no retiradas pendientes">
              {listState.pageData.content.map((order) => {
                const isSelected = selectedDetail?.ordenId === order.ordenId;
                return (
                  <li
                    key={order.ordenId}
                    className={`unclaimed-order-row${isSelected ? ' unclaimed-order-row--selected' : ''}`}
                  >
                    <div className="unclaimed-order-meta">
                      <div className="unclaimed-order-title">
                        <strong>{order.codigoOrden}</strong>
                        <span className="unclaimed-status-pill unclaimed-status-pill--pending">
                          {formatOrderStatus(order.estado)}
                        </span>
                      </div>
                      <span style={{ fontSize: '0.9rem', color: '#5e4b42' }}>
                        {order.cafeteriaNombre} · {order.cantidadItems}{' '}
                        {order.cantidadItems === 1 ? 'ítem' : 'ítems'} · Total:{' '}
                        <strong>{formatClpAmount(order.montoTotal)}</strong>
                        {order.retiroHasta
                          ? ` · Venció: ${formatSantiagoDateTime(order.retiroHasta)}`
                          : order.pagadoAt
                            ? ` · Pago: ${formatSantiagoDateTime(order.pagadoAt)}`
                            : ''}
                      </span>
                    </div>

                    <button
                      type="button"
                      className="unclaimed-btn-primary"
                      disabled={submitting || detailLoading || Boolean(recoverablePendingError)}
                      aria-label={`Revisar pedido ${order.codigoOrden}`}
                      onClick={() => void openOrderForReview(order)}
                    >
                      Revisar pedido
                    </button>
                  </li>
                );
              })}
            </ul>

            {listState.pageData.totalPages > 1 && (
              <nav className="unclaimed-pagination" aria-label="Paginación de no retirados">
                <button
                  type="button"
                  className="unclaimed-btn-secondary"
                  disabled={listState.pageData.first}
                  onClick={() => setPage((prev) => Math.max(0, prev - 1))}
                >
                  Anterior
                </button>
                <span>
                  Página {listState.pageData.number + 1} de {listState.pageData.totalPages} (
                  {listState.pageData.totalElements} pendientes)
                </span>
                <button
                  type="button"
                  className="unclaimed-btn-secondary"
                  disabled={listState.pageData.last}
                  onClick={() => setPage((prev) => prev + 1)}
                >
                  Siguiente
                </button>
              </nav>
            )}
          </>
        )}
      </section>
    </WrapperTag>
  );
}
