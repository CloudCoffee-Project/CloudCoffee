import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { connectCatalogStockStream } from '../../services/catalog';
import {
  createOffer, deactivateOffer, formatOfferError, readActiveOfferProducts, readOffers, reactivateOffer, updateOfferPrice,
  validateInitialStock, validateOfferPrice, type ActiveOfferProduct, type AdminOffer,
} from '../../services/offers';
import type { SpringPage } from '../../services/cafeteriaAdmin';
import { ApiRequestError } from '../../services/httpClient';
import { collectUnmappedErrorMessages, extractFieldErrors } from '../../utils/formValidation';

interface Props { cafeteriaId: string }

function clp(value: number) {
  return new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(value);
}

export function OffersManagementSection({ cafeteriaId }: Props) {
  const [offers, setOffers] = useState<SpringPage<AdminOffer> | null>(null);
  const [products, setProducts] = useState<ActiveOfferProduct[]>([]);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [editing, setEditing] = useState<AdminOffer | null>(null);
  const [confirming, setConfirming] = useState<AdminOffer | null>(null);
  const [creating, setCreating] = useState(false);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void Promise.all([
      readOffers(cafeteriaId, page, query, controller.signal),
      readActiveOfferProducts(cafeteriaId, controller.signal),
    ]).then(([offerPage, productPage]) => {
      if (controller.signal.aborted) return;
      setOffers(offerPage);
      setProducts(productPage.content);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(formatOfferError(failure));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [cafeteriaId, page, query, revision]);

  useEffect(() => connectCatalogStockStream({
    cafeteriaIds: [cafeteriaId],
    onStockEvent: (event) => {
      if (event.payload.cafeteriaId === cafeteriaId) refresh();
    },
    onReconnect: refresh,
  }), [cafeteriaId, refresh]);

  function applySearch(event: FormEvent) {
    event.preventDefault();
    setEditing(null);
    setConfirming(null);
    setPage(0);
    setQuery(search.trim());
  }

  async function afterMutation(message: string) {
    setFeedback(message);
    setError('');
    setEditing(null);
    setConfirming(null);
    refresh();
  }

  return (
    <section className="admin-cafeterias-section" aria-labelledby="offers-heading">
      <header className="admin-list-header">
        <div>
          <h2 id="offers-heading">Ofertas y Precios</h2>
          <p>Crea y administra ofertas únicamente para tu cafetería asignada.</p>
        </div>
        <button type="button" className="btn-primary" onClick={() => { setCreating(true); setEditing(null); setFeedback(''); }}>
          Crear oferta
        </button>
      </header>

      <p>La disponibilidad por stock se muestra por separado del estado administrativo. Para cambiar stock usa <Link to="/admin/inventario">Inventario y Stock</Link>.</p>
      <form className="admin-filters-bar" onSubmit={applySearch}>
        <label>Buscar producto<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <button className="admin-btn-secondary" disabled={loading}>Buscar</button>
        <button type="button" className="admin-btn-secondary" onClick={refresh} disabled={loading}>Actualizar</button>
      </form>

      {loading && <p role="status">Consultando ofertas…</p>}
      {error && <p role="alert" className="admin-feedback-error">{error}</p>}
      {feedback && <p role="status" className="admin-feedback-success">{feedback}</p>}

      {offers && (
        offers.content.length === 0 ? <p>Aún no hay ofertas registradas en tu cafetería.</p> : (
          <div className="admin-sales-table-wrapper">
            <table className="admin-sales-table" aria-label="Ofertas de la cafetería">
              <thead><tr>{['Producto', 'Precio', 'Estado administrativo', 'Disponibilidad', 'Reservadas', 'Versión', 'Acciones'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
              <tbody>{offers.content.map((offer) => (
                <tr key={offer.id}>
                  <th scope="row">{offer.productoNombre}</th>
                  <td>{clp(Number(offer.precio))}</td>
                  <td>{offer.activa ? 'Activa' : 'Retirada'}</td>
                  <td>{!offer.activa ? 'No visible en catálogo' : offer.stock > 0 ? 'Disponible' : 'Agotada'}</td>
                  <td>{offer.reservadas}</td>
                  <td>{offer.version}</td>
                  <td>
                    <button type="button" className="admin-btn-secondary" disabled={!offer.activa} onClick={() => { setCreating(false); setEditing(offer); setConfirming(null); }}>Editar precio</button>
                    {' '}
                    {offer.activa
                      ? <button type="button" className="admin-btn-danger" onClick={() => { setConfirming(offer); setEditing(null); }}>Dar de baja</button>
                      : <button type="button" className="admin-btn-secondary" onClick={() => void reactivateOffer(cafeteriaId, offer.id).then(() => afterMutation('Oferta reactivada.')).catch((failure) => setError(formatOfferError(failure)))}>Reactivar</button>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )
      )}

      {offers && offers.totalPages > 1 && (
        <nav className="admin-pagination" aria-label="Páginas de ofertas">
          <button disabled={page === 0} onClick={() => setPage((value) => value - 1)}>Anterior</button>
          <span>Página {page + 1} de {offers.totalPages}</span>
          <button disabled={page + 1 >= offers.totalPages} onClick={() => setPage((value) => value + 1)}>Siguiente</button>
        </nav>
      )}

      {creating && <CreateOfferForm cafeteriaId={cafeteriaId} products={products} onCancel={() => setCreating(false)} onDone={afterMutation} />}
      {editing && <EditOfferForm offer={editing} cafeteriaId={cafeteriaId} onCancel={() => setEditing(null)} onDone={afterMutation} />}
      {confirming && (
        <div className="admin-confirm-box admin-cafeteria-row" role="alert">
          <div><strong>Confirmar baja de {confirming.productoNombre}</strong><p>La oferta dejará de mostrarse en el catálogo, conservando stock, reservas y snapshots.</p></div>
          <div className="admin-form-actions">
            <button type="button" className="admin-btn-danger" onClick={() => void deactivateOffer(cafeteriaId, confirming.id).then(() => afterMutation('Oferta retirada correctamente.')).catch((failure) => setError(formatOfferError(failure)))}>Confirmar baja</button>
            <button type="button" className="admin-btn-secondary" onClick={() => setConfirming(null)}>Cancelar</button>
          </div>
        </div>
      )}
    </section>
  );
}

interface CreateProps { cafeteriaId: string; products: ActiveOfferProduct[]; onCancel: () => void; onDone: (message: string) => Promise<void> | void }

function CreateOfferForm({ cafeteriaId, products, onCancel, onDone }: CreateProps) {
  const [productoId, setProductoId] = useState('');
  const [price, setPrice] = useState('');
  const [stock, setStock] = useState('');
  const [priceError, setPriceError] = useState('');
  const [stockError, setStockError] = useState('');
  const [productError, setProductError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const intent = useRef<{ key: string; productoId: string; price: number; stock: number } | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const priceMessage = validateOfferPrice(price);
    const stockMessage = validateInitialStock(stock);
    setPriceError(priceMessage ?? '');
    setStockError(stockMessage ?? '');
    setProductError(!productoId ? 'Debes seleccionar un producto activo.' : '');
    setError('');
    if (priceMessage || stockMessage || !productoId) return;
    const product = products.find((item) => item.productoId === productoId);
    if (!product || !product.activo) {
      setProductError('El producto seleccionado está inactivo.');
      return;
    }
    const nextPrice = Number(price);
    const nextStock = Number(stock);
    if (!intent.current || intent.current.productoId !== productoId || intent.current.price !== nextPrice || intent.current.stock !== nextStock) {
      intent.current = { key: crypto.randomUUID(), productoId, price: nextPrice, stock: nextStock };
    }
    setSaving(true);
    try {
      await createOffer(cafeteriaId, productoId, nextPrice, nextStock, intent.current.key);
      await onDone('Oferta creada correctamente.');
    } catch (failure) {
      const mapped = extractFieldErrors(failure, {
        productoId: 'productoId',
        precio: 'price',
        stockInicial: 'stock',
      });
      if (mapped.productoId) setProductError(mapped.productoId);
      if (mapped.price) setPriceError(mapped.price);
      if (mapped.stock) setStockError(mapped.stock);
      if (
        failure instanceof ApiRequestError &&
        failure.code === 'PRODUCTO_INACTIVO' &&
        !mapped.productoId
      ) {
        setProductError(formatOfferError(failure));
      } else {
        const unmapped = collectUnmappedErrorMessages(failure, ['productoId', 'precio', 'stockInicial']);
        if (Object.keys(mapped).length === 0) {
          setError(formatOfferError(failure));
        } else if (unmapped.length > 0) {
          setError(unmapped.join(' '));
        }
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="admin-form-grid" aria-label="Crear oferta" noValidate onSubmit={submit}>
      <div className="admin-form-field">
        <label>
          Producto activo
          <select
            value={productoId}
            disabled={saving}
            aria-invalid={Boolean(productError)}
            aria-describedby={productError ? 'create-offer-product-error' : undefined}
            onChange={(event) => {
              setProductoId(event.target.value);
              setProductError('');
              setError('');
            }}
          >
            <option value="">Selecciona un producto</option>
            {products.map((product) => (
              <option key={product.productoId} value={product.productoId}>
                {product.nombre}
              </option>
            ))}
          </select>
        </label>
        {productError && (
          <span id="create-offer-product-error" role="alert" className="admin-field-error">
            {productError}
          </span>
        )}
      </div>
      <div className="admin-form-field">
        <label>
          Precio CLP
          <input
            type="number"
            min="1"
            max="1000000"
            step="1"
            value={price}
            disabled={saving}
            aria-invalid={Boolean(priceError)}
            aria-describedby={priceError ? 'create-offer-price-error' : undefined}
            onChange={(event) => {
              setPrice(event.target.value);
              setPriceError('');
              setError('');
            }}
          />
        </label>
        {priceError && (
          <span id="create-offer-price-error" role="alert" className="admin-field-error">
            {priceError}
          </span>
        )}
      </div>
      <div className="admin-form-field">
        <label>
          Stock inicial
          <input
            type="number"
            min="0"
            max="100000"
            step="1"
            value={stock}
            disabled={saving}
            aria-invalid={Boolean(stockError)}
            aria-describedby={stockError ? 'create-offer-stock-error' : undefined}
            onChange={(event) => {
              setStock(event.target.value);
              setStockError('');
              setError('');
            }}
          />
        </label>
        {stockError && (
          <span id="create-offer-stock-error" role="alert" className="admin-field-error">
            {stockError}
          </span>
        )}
      </div>
      <div className="admin-form-actions">
        <button className="btn-primary" disabled={saving}>
          {saving ? 'Creando…' : 'Guardar oferta'}
        </button>
        <button type="button" className="admin-btn-secondary" disabled={saving} onClick={onCancel}>
          Cancelar
        </button>
      </div>
      {error && (
        <p role="alert" className="admin-feedback-error">
          {error}
        </p>
      )}
    </form>
  );
}

function EditOfferForm({ cafeteriaId, offer, onCancel, onDone }: { cafeteriaId: string; offer: AdminOffer; onCancel: () => void; onDone: (message: string) => Promise<void> | void }) {
  const [price, setPrice] = useState(String(offer.precio));
  const [priceError, setPriceError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const message = validateOfferPrice(price);
    setPriceError(message ?? '');
    setError('');
    if (message) return;
    setSaving(true);
    try {
      await updateOfferPrice(cafeteriaId, offer.id, Number(price), offer.version);
      await onDone('Precio actualizado. El catálogo reflejará el nuevo precio.');
    } catch (failure) {
      const mapped = extractFieldErrors(failure, { precio: 'price' });
      if (mapped.price) {
        setPriceError(mapped.price);
        const unmapped = collectUnmappedErrorMessages(failure, ['precio']);
        if (unmapped.length > 0) setError(unmapped.join(' '));
      } else {
        setError(formatOfferError(failure));
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="admin-form-grid" aria-label={`Editar precio de ${offer.productoNombre}`} noValidate onSubmit={submit}>
      <p><strong>{offer.productoNombre}</strong> · Versión {offer.version}</p>
      <div className="admin-form-field">
        <label>
          Precio CLP
          <input
            type="number"
            min="1"
            max="1000000"
            step="1"
            value={price}
            disabled={saving}
            aria-invalid={Boolean(priceError)}
            aria-describedby={priceError ? 'edit-offer-price-error' : undefined}
            onChange={(event) => {
              setPrice(event.target.value);
              setPriceError('');
              setError('');
            }}
          />
        </label>
        {priceError && (
          <span id="edit-offer-price-error" role="alert" className="admin-field-error">
            {priceError}
          </span>
        )}
      </div>
      <p>El stock no se modifica desde este formulario.</p>
      <div className="admin-form-actions"><button className="btn-primary" disabled={saving}>{saving ? 'Guardando…' : 'Guardar precio'}</button><button type="button" className="admin-btn-secondary" disabled={saving} onClick={onCancel}>Cancelar</button></div>
      {error && <p role="alert" className="admin-feedback-error">{error}</p>}
    </form>
  );
}
