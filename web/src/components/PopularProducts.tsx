import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { getPopularProducts } from '../services/popularProducts';
import type { ProductDetail } from '../services/catalog';
import { useSelectedCampusId } from '../services/selectedCampus';
import { ProductImage } from './ProductImage';

const ROTATION_INTERVAL = 5000;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function moveProducts(list: HTMLUListElement, direction: -1 | 1) {
  const first = list.querySelector('li');
  const second = list.querySelector<HTMLLIElement>('li + li');
  const end = list.scrollWidth - list.clientWidth;
  if (!first || !second || end <= 1) return;

  if (direction === 1 && list.scrollLeft >= end - 1) {
    list.scrollTo({ left: 0 });
  } else if (direction === -1 && list.scrollLeft <= 1) {
    list.scrollTo({ left: end });
  } else {
    list.scrollBy({ left: direction * (second.offsetLeft - first.offsetLeft) });
  }
}

export function PopularProducts() {
  const campusId = useSelectedCampusId();
  const [products, setProducts] = useState<ProductDetail[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [hasOverflow, setHasOverflow] = useState(false);
  const [rotating, setRotating] = useState(() => !window.matchMedia?.(REDUCED_MOTION).matches);
  const track = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setProducts(undefined);
    setError(false);
    void getPopularProducts(campusId, controller.signal).then(value => {
      if (!controller.signal.aborted) setProducts(value);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [campusId, attempt]);

  useEffect(() => {
    const list = track.current;
    if (!list) {
      setHasOverflow(false);
      return;
    }
    const measure = () => setHasOverflow(list.scrollWidth - list.clientWidth > 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [products]);

  useEffect(() => {
    const preference = window.matchMedia?.(REDUCED_MOTION);
    const stopForReducedMotion = (event: MediaQueryListEvent) => {
      if (event.matches) setRotating(false);
    };
    preference?.addEventListener?.('change', stopForReducedMotion);
    return () => preference?.removeEventListener?.('change', stopForReducedMotion);
  }, []);

  useEffect(() => {
    if (!hasOverflow || !rotating) return;
    const timer = window.setInterval(() => {
      const list = track.current;
      if (!list || document.hidden || list.matches(':hover')) return;
      const { top, bottom } = list.getBoundingClientRect();
      if (top < window.innerHeight && bottom > 0) moveProducts(list, 1);
    }, ROTATION_INTERVAL);
    return () => window.clearInterval(timer);
  }, [hasOverflow, rotating, products]);

  function moveManually(direction: -1 | 1) {
    setRotating(false);
    if (track.current) moveProducts(track.current, direction);
  }

  return (
    <section className="popular-section" aria-label="Productos más pedidos" aria-roledescription="carrusel">
      <header>
        <div>
          <h2>Los más pedidos</h2>
          <p>{campusId ? 'Los favoritos disponibles en tu campus.' : 'Descubre los favoritos de nuestras cafeterías.'}</p>
        </div>
        {hasOverflow && (
          <div className="carousel-controls">
            <button type="button" className="carousel-rotation" onClick={() => setRotating(value => !value)}>
              {rotating ? 'Pausar' : 'Reproducir'}
            </button>
            <button type="button" aria-label="Productos anteriores" onClick={() => moveManually(-1)}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14.5 6.5-5 5.5 5 5.5" /></svg></button>
            <button type="button" aria-label="Productos siguientes" onClick={() => moveManually(1)}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9.5 6.5 5 5.5-5 5.5" /></svg></button>
          </div>
        )}
      </header>
      {error ? <div role="alert"><p>No pudimos cargar los productos más pedidos.</p><button className="btn-outline" onClick={() => setAttempt(value => value + 1)}>Reintentar</button></div>
        : !products ? <p role="status">Cargando los favoritos…</p>
        : !products.length ? <p role="status">Pronto encontrarás aquí los favoritos. <Link to="/campus" state={{ fromHome: true }}>Explorar el catálogo →</Link></p>
        : (
          <ul className="popular-track" ref={track} onFocus={() => setRotating(false)} onPointerDown={() => setRotating(false)}>
            {products.map((product, index) => (
              <li key={product.id}>
                <Link className="popular-card" to={`/catalogo/productos/${encodeURIComponent(product.id)}${campusId ? `?campusId=${encodeURIComponent(campusId)}` : ''}`}>
                  <div className="popular-photo">
                    <ProductImage src={product.imagenUrl} name={product.nombre} />
                    <span className="popular-rank">#{index + 1}</span>
                  </div>
                  <h3>{product.nombre}</h3>
                  <p>{product.descripcion}</p>
                  <span className="popular-open">Ver producto →</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
