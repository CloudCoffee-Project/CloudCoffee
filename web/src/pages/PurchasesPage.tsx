import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../hooks/useAuth';
import { ApiRequestError } from '../services/httpClient';
import { listPurchases, paymentState, type PurchasePage } from '../services/purchases';
import './CheckoutPage.css';
import './OrdersPage.css';

export const purchaseMoney = (monto: number) => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(monto);
export const purchaseDate = (fecha?: string | null) => fecha ? new Date(fecha).toLocaleString('es-CL') : 'Sin fecha';
export const purchaseError = (cause: unknown) => cause instanceof ApiRequestError ? cause.detail : 'No se pudo consultar la compra. Vuelve a intentarlo.';

export function PurchasesPage() {
  const { userId } = useAuth();
  const [params] = useSearchParams();
  return <PurchaseHistory key={`${userId}:${params.get('page') ?? '0'}`} />;
}

function PurchaseHistory() {
  const [params, setParams] = useSearchParams();
  const input = Number(params.get('page') ?? 0);
  const page = Number.isSafeInteger(input) && input >= 0 ? input : 0;
  const [data, setData] = useState<PurchasePage | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController(); setData(null); setError('');
    void listPurchases(page, abort.signal).then(value => { if (!abort.signal.aborted) setData(value); })
      .catch(cause => { if (!abort.signal.aborted) setError(purchaseError(cause)); });
    return () => abort.abort();
  }, [page, attempt]);
  return <section className="checkout-page orders-page customer-history" aria-labelledby="customer-history-title">
    <header className="role-banner customer-history-header">
      <div>
        <h1 id="customer-history-title">Mis Compras</h1>
        <p>Revisa el estado de tus pedidos y sus comprobantes.</p>
      </div>
      <Link className="role-banner-action" to="/catalogo">Ir al catálogo</Link>
    </header>
    {error ? <div className="customer-history-state"><p role="alert">{error}</p><button className="btn-outline" onClick={() => setAttempt(v => v + 1)}>Reintentar</button></div>
      : !data ? <p className="customer-history-state" role="status">Cargando compras…</p> : <>
        {data.content.length === 0 ? <p className="customer-history-state">No hay compras en esta página.</p> : <ul className="purchase-history customer-history-list">
          {data.content.map(compra => <li className="checkout-result purchase-card" key={compra.compraId}>
            <div className="customer-purchase-heading">
              <h2>{compra.ordenes.map(order => order.cafeteriaNombre).join(' · ') || 'Compra'}</h2>
              <strong>{purchaseMoney(compra.montoTotal)}</strong>
            </div>
            {compra.creadoAt && <time className="purchase-date" dateTime={compra.creadoAt}>{purchaseDate(compra.creadoAt)}</time>}
            <div className="purchase-status-line">
              <span className={`order-status status-${compra.estado}`}>Estado: {compra.estado.replaceAll('_', ' ')}</span>
              <span>Pago: {paymentState(compra).replaceAll('_', ' ')}</span>
            </div>
            <Link className="customer-purchase-detail" to={`/compras/${encodeURIComponent(compra.compraId)}`}
              aria-label={`Ver detalle de compra ${compra.compraId}`}>
              Ver detalle <span aria-hidden="true">→</span>
            </Link>
          </li>)}
        </ul>}
        {(data.totalPages > 1 || page > 0) && <nav aria-label="Paginación de compras">
          <button disabled={page === 0} onClick={() => setParams({ page: String(page - 1) })}>Anterior</button>
          <span> Página {page + 1} de {Math.max(data.totalPages, 1)} · {data.totalElements} compras </span>
          <button disabled={data.last} onClick={() => setParams({ page: String(page + 1) })}>Siguiente</button>
        </nav>}
      </>}
  </section>;
}
