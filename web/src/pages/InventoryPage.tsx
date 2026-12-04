import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { CashierCafeteriaName } from '../components/cashier/CashierCafeteriaName';
import { useAuth } from '../hooks/useAuth';
import { connectCatalogStockStream } from '../services/catalog';
import { type SpringPage } from '../services/cafeteriaAdmin';
import { ApiRequestError } from '../services/httpClient';
import {
  adjustInventory, adjustmentReasons, readInventory, type AdjustmentReason, type InventoryOffer,
} from '../services/inventory';
import './AdminPanelPage.css';

export function InventoryPage() {
  const { role, cafeteriaId, userId } = useAuth();
  if (role !== 'CAJERO' && role !== 'ADMIN_CAFETERIA') return <p role="alert">Acceso restringido al personal de cafetería.</p>;
  if (!cafeteriaId) return <p role="status">Tu cuenta no tiene una cafetería asignada.</p>;
  return (
    <section className={role === 'CAJERO' ? 'admin-panel' : 'admin-panel-notice'}>
      {role === 'CAJERO' && <Link to="/cajero">Volver a pedidos</Link>}
      <Inventory key={JSON.stringify([role, userId, cafeteriaId])} cafeteriaId={cafeteriaId}
        showCafeteria={role === 'CAJERO'} />
    </section>
  );
}

function Inventory({ cafeteriaId, showCafeteria }: { cafeteriaId: string; showCafeteria: boolean }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const [data, setData] = useState<SpringPage<InventoryOffer> | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [editing, setEditing] = useState<InventoryOffer | null>(null);
  const [saving, setSaving] = useState(false);
  const currentRead = useRef<AbortController | null>(null);
  const adjustmentTrigger = useRef<HTMLButtonElement | null>(null);
  const adjustmentId = useId();

  useEffect(() => {
    const controller = new AbortController();
    currentRead.current = controller;
    setLoading(true);
    setReadError('');
    readInventory(cafeteriaId, page, query, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        if (page > 0 && page >= result.totalPages) {
          setPage(Math.max(0, result.totalPages - 1));
          return;
        }
        setData(result);
        setAuthorized(true);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setData(null);
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          setEditing(null);
          setAuthorized(false);
        }
        setReadError(error instanceof ApiRequestError ? error.detail : 'No se pudo consultar el inventario.');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [cafeteriaId, page, query, revision]);

  useEffect(() => {
    if (!authorized) {
      window.addEventListener('online', refresh);
      return () => window.removeEventListener('online', refresh);
    }
    const seenVersions = new Map<string, number>();
    let firstConnection = true;
    return connectCatalogStockStream({
      cafeteriaIds: [cafeteriaId],
      onStockEvent: ({ payload }) => {
        if (payload.cafeteriaId !== cafeteriaId) return;
        if (payload.version !== undefined) {
          if ((seenVersions.get(payload.ofertaId) ?? -1) >= payload.version) return;
          seenVersions.set(payload.ofertaId, payload.version);
        }
        // El evento no incluye reservas. HTTP entrega una sola fotografía de ambos saldos.
        refresh();
      },
      onConnectionStateChange: (state) => {
        if (state === 'connected' && firstConnection) {
          firstConnection = false;
          refresh();
        }
      },
      onReconnect: refresh,
    });
  }, [authorized, cafeteriaId, refresh]);

  const applySearch = (event: FormEvent) => {
    event.preventDefault();
    setEditing(null);
    setPage(0);
    setQuery(search.trim());
  };

  return <>
    <h2>Inventario y stock</h2>
    {showCafeteria && authorized && <CashierCafeteriaName cafeteriaId={cafeteriaId} />}
    <p>El total suma las unidades disponibles y las reservadas. Cada ajuste suma o resta unidades disponibles y conserva las reservas.</p>
    <form className="admin-filters-bar" onSubmit={applySearch}>
      <label>Buscar producto<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <button className="admin-btn-secondary" disabled={saving}>Buscar</button>
      <button type="button" className="admin-btn-secondary" onClick={refresh} disabled={loading || saving}>Actualizar</button>
    </form>
    {loading && <p role="status">Consultando inventario…</p>}
    {readError && <p role="alert" className="admin-feedback-error">{readError}</p>}
    {feedback && <p role="status">{feedback}</p>}
    {editing && <AdjustmentForm key={`${editing.id}/${editing.version}`} id={adjustmentId} offer={editing} cafeteriaId={cafeteriaId}
      saving={saving} setSaving={setSaving} onCancel={() => {
        setEditing(null);
        adjustmentTrigger.current?.focus();
      }}
      onDone={message => { setEditing(null); setFeedback(message); refresh(); }}
      onForbidden={message => {
        currentRead.current?.abort();
        setEditing(null);
        setFeedback('');
        setReadError(message);
        setAuthorized(false);
        setData(null);
        setLoading(false);
      }}
    />}
    {data && (data.content.length === 0 ? <p>{query ? 'Sin coincidencias para la búsqueda.' : 'La cafetería aún no tiene ofertas.'}</p> : <>
      <div className="admin-sales-table-wrapper">
        <table className="admin-sales-table" aria-label="Ofertas de la cafetería">
          <thead><tr>{['Producto', 'Estado', 'Disponibles', 'Reservadas', 'Total', 'Versión', 'Ajuste'].map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{data.content.map(offer => (
            <tr key={offer.id}>
              <th scope="row">{offer.productoNombre}</th>
              <td>{!offer.activa ? 'Retirada' : offer.stock ? 'Disponible' : 'Agotada'}</td>
              <td>{offer.stock}</td><td>{offer.reservadas}</td><td>{offer.stock + offer.reservadas}</td><td>{offer.version}</td>
              <td><button type="button" className="admin-btn-secondary" disabled={saving}
                aria-label={`Ajustar ${offer.productoNombre}`}
                aria-expanded={editing?.id === offer.id}
                aria-controls={editing?.id === offer.id ? adjustmentId : undefined}
                onClick={event => {
                  adjustmentTrigger.current = event.currentTarget;
                  setEditing(current => current?.id === offer.id ? null : offer);
                  setFeedback('');
                }}>Ajustar</button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {data.totalPages > 1 && <nav className="admin-pagination" aria-label="Páginas de inventario">
        <button disabled={page === 0 || loading || saving} onClick={() => { setEditing(null); setPage(page - 1); }}>Anterior</button>
        <span>Página {page + 1} de {data.totalPages}</span>
        <button disabled={page + 1 >= data.totalPages || loading || saving} onClick={() => { setEditing(null); setPage(page + 1); }}>Siguiente</button>
      </nav>}
    </>)}
  </>;
}

interface AdjustmentFormProps {
  id: string;
  offer: InventoryOffer;
  cafeteriaId: string;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onCancel: () => void;
  onDone: (message: string) => void;
  onForbidden: (message: string) => void;
}

function AdjustmentForm({ id, offer, cafeteriaId, saving, setSaving, onCancel, onDone, onForbidden }: AdjustmentFormProps) {
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState<AdjustmentReason>('REPOSICION');
  const [error, setError] = useState('');
  const intent = useRef<{ cantidad: number; motivo: AdjustmentReason; key: string } | null>(null);
  const pending = useRef<AbortController | null>(null);
  const quantityInput = useRef<HTMLInputElement>(null);
  useEffect(() => { quantityInput.current?.focus(); }, []);
  useEffect(() => () => {
    if (pending.current) {
      pending.current.abort();
      setSaving(false);
    }
  }, [setSaving]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    if (!quantity.trim()) {
      setError('Ingresa la cantidad a sumar o restar.');
      return;
    }
    const delta = Number(quantity);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 10000) {
      setError('Ingresa un entero distinto de cero entre -10000 y 10000.');
      return;
    }
    if (offer.stock + delta < 0) {
      setError('El ajuste supera el stock disponible. Las unidades reservadas están comprometidas.');
      return;
    }
    if (!intent.current || intent.current.cantidad !== delta || intent.current.motivo !== reason) {
      intent.current = { cantidad: delta, motivo: reason, key: crypto.randomUUID() };
    }
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError('');
    try {
      await adjustInventory(cafeteriaId, offer, delta, reason, intent.current.key, controller.signal);
      if (!controller.signal.aborted) onDone('Ajuste registrado.');
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiRequestError && (failure.status === 403 || failure.status === 401)) {
        onForbidden(failure.detail);
      } else if (failure instanceof ApiRequestError && (failure.status === 409 || failure.status === 404)) {
        onDone(`${failure.detail} Revisa el inventario actualizado antes de volver a ajustar.`);
      } else {
        setError(
          failure instanceof ApiRequestError
            ? (failure.errors.length > 0
              ? failure.errors.map((item) => item.message).join(' ')
              : failure.detail)
            : 'No se pudo confirmar el ajuste. Puedes reintentar.',
        );
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <form id={id} className="admin-form-grid admin-panel-notice" aria-label={`Ajustar stock de ${offer.productoNombre}`}
    noValidate onSubmit={submit}>
    <p><strong>{offer.productoNombre}</strong> · {offer.stock} disponibles · Versión {offer.version}</p>
    <label>Cantidad a sumar o restar<input ref={quantityInput} type="number" min="-10000" max="10000" step="1"
      aria-invalid={Boolean(error)} aria-describedby={error ? 'inventory-adjust-error' : undefined}
      disabled={saving} value={quantity} onChange={e => { setQuantity(e.target.value); setError(''); }} /></label>
    <label>Motivo<select value={reason} onChange={e => { setReason(e.target.value as AdjustmentReason); setError(''); }} disabled={saving}>
      {Object.entries(adjustmentReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <div className="admin-form-actions">
      <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Guardando…' : 'Guardar ajuste'}</button>
      <button type="button" className="admin-btn-secondary" disabled={saving} onClick={onCancel}>Cancelar</button>
    </div>
    {error && <p id="inventory-adjust-error" className="admin-feedback-error" role="alert">{error}</p>}
  </form>;
}
