import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { PaymentCheckout } from '../components/PaymentCheckout';
import { ProductImage } from '../components/ProductImage';
import { paymentSessionOwner } from '../services/payments';
import {
  CART_UPDATED_EVENT,
  CART_STORAGE_KEY,
  connectCatalogStockStream,
  readCartItems,
  reconcileCartWithStock,
  type CartItem,
} from '../services/catalog';
import { AUTH_SESSION_EVENT, ApiRequestError } from '../services/httpClient';
import {
  cancelPurchase,
  clearPendingPurchaseCreation,
  clearPurchaseActionKey,
  clearSavedPurchase,
  confirmPurchase,
  connectPurchaseRealtimeStream,
  createPurchase,
  getPurchase,
  getPurchaseActionKey,
  isPurchase,
  newIdempotencyKey,
  readPendingPurchaseCreation,
  readSavedPurchase,
  reconcilePurchaseFromHttp,
  reconcilePurchaseRealtimeEvent,
  savePendingPurchaseCreation,
  savePurchase,
  shouldReuseIdempotencyKey,
  type PendingPurchaseCreation,
  type Purchase,
  type PurchaseRequestItem,
} from '../services/purchases';
import { decodeSessionToken } from '../utils/jwt';
import './CheckoutPage.css';
const clpFormatter = new Intl.NumberFormat('es-CL', {
  style: 'currency',
  currency: 'CLP',
  maximumFractionDigits: 0,
});

function formatPrice(amount: number): string {
  return clpFormatter.format(amount);
}

function CheckoutProductRow({ name, productId, imageUrl, cafeteria, quantity, subtotal }: {
  name: string;
  productId?: string;
  imageUrl?: string | null;
  cafeteria?: string;
  quantity: number;
  subtotal: number;
}) {
  return (
    <li className="checkout-product">
      <ProductImage productId={productId} src={imageUrl} name={name} />
      <div className="checkout-product-details">
        <strong>{name}</strong>
        <div className="checkout-product-meta">
          {cafeteria && <span>{cafeteria}</span>}
          <span>{quantity} {quantity === 1 ? 'unidad' : 'unidades'}</span>
        </div>
      </div>
      <strong className="checkout-product-subtotal">
        <span className="visually-hidden">Subtotal </span>{formatPrice(subtotal)}
      </strong>
    </li>
  );
}

function purchaseErrorMessage(error: unknown): string {
  if (!(error instanceof ApiRequestError)) {
    return 'No se pudo completar la operación. Inténtalo nuevamente.';
  }

  if (error.code === 'STOCK_INSUFICIENTE') {
    return 'El stock cambió y no se pudo confirmar la compra. Puedes volver a intentarlo o cancelarla.';
  }
  if (error.code === 'RESERVA_VENCIDA') {
    return 'El plazo de esta reserva venció. Elige Nueva compra para volver al carrito actual.';
  }
  if (error.code === 'PRECIO_CAMBIO') {
    return 'El precio cambió. Revisa el total actualizado antes de volver a confirmar.';
  }
  if (error.code === 'IDEMPOTENCY_IN_PROGRESS' || error.code === 'OPERACION_PENDIENTE') {
    return 'La operación sigue procesándose. Reintenta en unos segundos; se conservará la misma clave.';
  }
  return error.detail;
}

function requestItems(items: CartItem[]): PurchaseRequestItem[] {
  return items.map(({ offerId, quantity }) => ({
    ofertaId: offerId,
    cantidad: quantity,
  }));
}

function clearCart(): void {
  localStorage.removeItem(CART_STORAGE_KEY);
  window.dispatchEvent(new Event(CART_UPDATED_EVENT));
}

export function CheckoutPage() {
  const [pendingIntent, setPendingIntent] = useState<PendingPurchaseCreation | null>(
    () => readPendingPurchaseCreation(),
  );
  const [cartItems, setCartItems] = useState<CartItem[]>(
    () => pendingIntent?.cartSnapshot ?? readCartItems(),
  );
  const [purchase, setPurchase] = useState<Purchase | null>(() => (
    pendingIntent || cartItems.length > 0 ? null : readSavedPurchase()
  ));
  const [errorMessage, setErrorMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sessionUserId, setSessionUserId] = useState<string | null>(
    () => decodeSessionToken(localStorage.getItem('accessToken') ?? '')?.userId ?? null,
  );
  const previousUserIdRef = useRef<string | null>(sessionUserId);
  const purchaseRef = useRef<Purchase | null>(purchase);
  const mountedRef = useRef(false);
  purchaseRef.current = purchase;

  const reconcileActivePurchaseByHttp = useCallback(async (compraId: string) => {
    const owner = paymentSessionOwner();
    try {
      const freshPurchase = await getPurchase(compraId);
      const current = purchaseRef.current;
      if (!mountedRef.current || owner !== paymentSessionOwner() || current?.compraId !== compraId) return;
      const reconciled = reconcilePurchaseFromHttp(current, freshPurchase);
      purchaseRef.current = reconciled;
      savePurchase(reconciled);
      setPurchase(reconciled);
    } catch (cause) {
      if (!mountedRef.current || owner !== paymentSessionOwner() || purchaseRef.current?.compraId !== compraId) return;
      if (cause instanceof ApiRequestError && [401, 403, 404].includes(cause.status ?? 0)) {
        purchaseRef.current = null;
        clearSavedPurchase();
        setPurchase(null);
      }
      // Conservar último estado válido si falla la relectura puntual
    }
  }, []);

  useEffect(() => {
    const syncCart = () => {
      if (!pendingIntent) {
        setCartItems(readCartItems());
      }
    };
    window.addEventListener(CART_UPDATED_EVENT, syncCart);
    window.addEventListener('storage', syncCart);
    return () => {
      window.removeEventListener(CART_UPDATED_EVENT, syncCart);
      window.removeEventListener('storage', syncCart);
    };
  }, [pendingIntent]);

  useEffect(() => {
    const syncSession = () => {
      const token = localStorage.getItem('accessToken');
      const decoded = token ? decodeSessionToken(token) : null;
      const nextUserId = decoded?.userId ?? null;

      if (
        (previousUserIdRef.current && previousUserIdRef.current !== nextUserId) ||
        (purchase?.clienteId && nextUserId && purchase.clienteId !== nextUserId)
      ) {
        clearSavedPurchase();
        clearPendingPurchaseCreation();
        clearCart();
        setPurchase(null);
        setPendingIntent(null);
        setCartItems([]);
        setErrorMessage('');
      }

      previousUserIdRef.current = nextUserId;
      setSessionUserId(nextUserId);
    };

    syncSession();
    window.addEventListener(AUTH_SESSION_EVENT, syncSession);
    window.addEventListener('storage', syncSession);
    return () => {
      window.removeEventListener(AUTH_SESSION_EVENT, syncSession);
      window.removeEventListener('storage', syncSession);
    };
  }, [purchase?.clienteId]);

  const activeCompraId = purchase?.compraId ?? '';
  const activeOrdenIdsKey = purchase
    ? purchase.ordenes.map((order) => order.ordenId).sort().join(',')
    : '';

  useEffect(() => {
    if (!sessionUserId || !activeCompraId) return;

    const ordenIds = activeOrdenIdsKey ? activeOrdenIdsKey.split(',').filter(Boolean) : [];
    return connectPurchaseRealtimeStream({
      compraId: activeCompraId,
      ordenIds,
      onEvent: (event) => {
        const current = purchaseRef.current;
        if (!current || current.compraId !== activeCompraId) return;
        const result = reconcilePurchaseRealtimeEvent(current, event);
        if (result.applied) {
          purchaseRef.current = result.purchase;
          savePurchase(result.purchase);
          setPurchase(result.purchase);
        }

        if (result.requiresHttpReconciliation) {
          void reconcileActivePurchaseByHttp(activeCompraId);
        }
      },
      onReconnect: () => {
        void reconcileActivePurchaseByHttp(activeCompraId);
      },
    });
  }, [sessionUserId, activeCompraId, activeOrdenIdsKey, reconcileActivePurchaseByHttp]);

  useEffect(() => {
    mountedRef.current = true;
    const saved = purchaseRef.current;
    if (saved) void reconcileActivePurchaseByHttp(saved.compraId);
    return () => { mountedRef.current = false; };
  }, [reconcileActivePurchaseByHttp]);

  const checkoutCafeteriaIdsKey = !purchase
    ? [...new Set(cartItems.map((item) => item.cafeteriaId))].sort().join(',')
    : '';

  useEffect(() => {
    if (!sessionUserId || purchase || !checkoutCafeteriaIdsKey) return;

    return connectCatalogStockStream({
      cafeteriaIds: checkoutCafeteriaIdsKey.split(',').filter(Boolean),
      onStockEvent: (event) => {
        reconcileCartWithStock(
          event.payload.ofertaId,
          event.payload.stockActual,
          event.payload.version,
        );
      },
      onReconnect: () => {
        setCartItems(readCartItems());
      },
    });
  }, [sessionUserId, purchase, checkoutCafeteriaIdsKey]);

  async function submitPurchase() {
    if (!pendingIntent && cartItems.length === 0) return;
    setIsSubmitting(true);
    setErrorMessage('');
    const owner = paymentSessionOwner();

    let intent = pendingIntent;
    try {
      if (!intent) {
        intent = {
          idempotencyKey: newIdempotencyKey(),
          items: requestItems(cartItems),
          cartSnapshot: cartItems,
        };
        savePendingPurchaseCreation(intent);
        setPendingIntent(intent);
      }

      const createdPurchase = await createPurchase(intent.items, intent.idempotencyKey);
      if (!mountedRef.current || owner !== paymentSessionOwner()) return;
      purchaseRef.current = createdPurchase;
      savePurchase(createdPurchase);
      clearPendingPurchaseCreation();
      clearCart();
      setPendingIntent(null);
      setCartItems([]);
      setPurchase(createdPurchase);
    } catch (error) {
      if (!mountedRef.current || owner !== paymentSessionOwner()) return;
      if (!shouldReuseIdempotencyKey(error)) {
        clearPendingPurchaseCreation();
        setPendingIntent(null);
      }
      setErrorMessage(purchaseErrorMessage(error));
    } finally {
      if (mountedRef.current) setIsSubmitting(false);
    }
  }

  async function resolvePurchase(action: 'confirmar' | 'cancelar') {
    if (!purchase) return;
    setIsSubmitting(true);
    setErrorMessage('');
    const owner = paymentSessionOwner();
    const key = getPurchaseActionKey(purchase.compraId, action);
    const isActivePurchase = () => mountedRef.current
      && owner === paymentSessionOwner()
      && purchaseRef.current?.compraId === purchase.compraId;

    try {
      const updatedPurchase = action === 'confirmar'
        ? await confirmPurchase(purchase.compraId, key)
        : await cancelPurchase(purchase.compraId, key);
      if (!isActivePurchase()) return;
      purchaseRef.current = updatedPurchase;
      savePurchase(updatedPurchase);
      clearPurchaseActionKey(purchase.compraId, action);
      setPurchase(updatedPurchase);
    } catch (error) {
      if (!isActivePurchase()) return;
      if (error instanceof ApiRequestError && error.code === 'PRECIO_CAMBIO') {
        const updatedPurchase = error.extensions.compra;
        if (isPurchase(updatedPurchase)) {
          purchaseRef.current = updatedPurchase;
          savePurchase(updatedPurchase);
          setPurchase(updatedPurchase);
        }
      }
      if (!shouldReuseIdempotencyKey(error)) {
        clearPurchaseActionKey(purchase.compraId, action);
      }
      setErrorMessage(purchaseErrorMessage(error));
    } finally {
      if (mountedRef.current) setIsSubmitting(false);
    }
  }

  function startNewPurchase() {
    purchaseRef.current = null;
    clearSavedPurchase();
    clearPendingPurchaseCreation();
    setPurchase(null);
    const updatedItems = readCartItems();
    setCartItems(updatedItems);
    setPendingIntent(null);
    setErrorMessage('');
  }

  const canResolveReview = purchase?.estado === 'revision_requerida';
  const canCancel = purchase && ['revision_requerida', 'pendiente_pago'].includes(purchase.estado);
  const estimatedTotal = cartItems.reduce((total, item) => total + item.price * item.quantity, 0);

  return (
    <section className="checkout-page" aria-labelledby="checkout-title">
      <header className="customer-page-header">
        <h1 id="checkout-title">Checkout</h1>
        {!purchase && <Link className="customer-page-link" to="/carrito">Volver al carrito</Link>}
      </header>

      {errorMessage && <p className="checkout-error" role="alert">{errorMessage}</p>}

      {purchase ? (
        <section className="checkout-result" aria-live="polite">
          <h2>Compra {purchase.compraId}</h2>
          <Link className="customer-page-link" to={`/compras/${encodeURIComponent(purchase.compraId)}`}>Ver detalle de la compra</Link>
          <p className="checkout-status">Estado: <strong>{purchase.estado.replaceAll('_', ' ')}</strong></p>
          <p className="checkout-server-total">
            Total informado por el servidor: <strong>{formatPrice(purchase.montoTotal)}</strong>
          </p>
          <ul className="checkout-orders">
            {purchase.ordenes.map((order) => (
              <li key={order.ordenId}>
                <div className="checkout-order-heading">
                  <strong>{order.cafeteriaNombre}</strong>
                  <span>{order.estado.replaceAll('_', ' ')}</span>
                  <strong>{formatPrice(order.montoTotal)}</strong>
                </div>
                {!!order.items?.length && (
                  <ul className="checkout-products">
                    {order.items.map((item) => (
                      <CheckoutProductRow
                        key={item.ordenItemId}
                        name={item.productoNombre}
                        productId={item.productoId}
                        quantity={item.cantidad}
                        subtotal={item.subtotal}
                      />
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {canResolveReview && (
            <p className="checkout-review-note" role="status">
              Una o más cafeterías requieren revisar stock. Puedes confirmar nuevamente la reserva o cancelar la compra.
            </p>
          )}
          {canResolveReview && (
            <button type="button" className="checkout-primary" disabled={isSubmitting} onClick={() => void resolvePurchase('confirmar')}>
              {isSubmitting ? 'Procesando…' : 'Confirmar disponibilidad'}
            </button>
          )}
          {canCancel && (
            <button type="button" className="checkout-secondary" disabled={isSubmitting} onClick={() => void resolvePurchase('cancelar')}>
              Cancelar compra
            </button>
          )}
          {purchase.estado === 'pendiente_pago' && (
            <PaymentCheckout key={purchase.compraId} compraId={purchase.compraId} />
          )}
          {purchase.estado === 'cancelado' && <p role="status">La compra fue cancelada.</p>}
          <button type="button" className="checkout-new-purchase" onClick={startNewPurchase}>
            Nueva compra
          </button>
        </section>
      ) : cartItems.length === 0 ? (
        <div className="checkout-empty">
          <h2>No hay productos para comprar.</h2>
          <Link className="checkout-primary" to="/catalogo">Ir al catálogo</Link>
        </div>
      ) : (
        <section className="checkout-review" aria-labelledby="checkout-review-title">
          <div className="checkout-review-items">
            <h2 id="checkout-review-title">Resumen del pedido</h2>
            <ul className="checkout-products">
              {cartItems.map((item) => (
                <CheckoutProductRow
                  key={item.offerId}
                  name={item.productName}
                  productId={item.productId}
                  imageUrl={item.productImageUrl}
                  cafeteria={item.cafeteriaName}
                  quantity={item.quantity}
                  subtotal={item.price * item.quantity}
                />
              ))}
            </ul>
          </div>
          <div className="checkout-estimate">
            <h3>Total estimado</h3>
            <strong className="checkout-estimate-total">{formatPrice(estimatedTotal)}</strong>
            <p>La disponibilidad y el total definitivo se validan al crear la compra.</p>
            <button type="button" className="checkout-primary" disabled={isSubmitting} onClick={() => void submitPurchase()}>
              {isSubmitting
                ? 'Enviando…'
                : pendingIntent
                  ? 'Reintentar creación'
                  : 'Crear compra'}
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
