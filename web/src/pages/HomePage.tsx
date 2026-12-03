import { Link } from 'react-router';
import { BrandArt } from '../components/BrandArt';
import { PopularProducts } from '../components/PopularProducts';
import { UctLogoLink } from '../components/UctLogoLink';
import { useAuth } from '../hooks/useAuth';

export function HomePage() {
  const { isLoggedIn, isLoading, role } = useAuth();
  const showGuestActions = !isLoggedIn && !isLoading;

  return (
    <section className="home-page" aria-labelledby="home-title">
      <header className="home-hero">
        <div className="home-copy">
          <div className="home-campus-links">
            <UctLogoLink />
            <a href="https://www.uct.cl/universidad/campus-universitario/" target="_blank" rel="noreferrer">
              Campus UCT <span aria-hidden="true">↗</span>
            </a>
          </div>
          <h1 id="home-title">Tu café listo,<br /><em>sin filas.</em></h1>
          <p>Elige tu café o snack, haz el pedido con anticipación y retíralo en tu campus.</p>
          <div className="home-actions">
            {showGuestActions && (
              <>
                <Link className="btn-primary" to="/registro">Registrarme gratis</Link>
                <Link className="btn-outline" to="/login">Iniciar sesión</Link>
              </>
            )}
            <Link className={showGuestActions ? 'home-catalog-link' : 'btn-primary'} to={role === 'CLIENTE' ? '/catalogo' : '/campus'} state={{ fromHome: true }}>
              Explorar el catálogo →
            </Link>
            {isLoggedIn && role === 'CLIENTE' && <Link className="btn-outline" to="/compras">Mis compras</Link>}
          </div>
        </div>
        <BrandArt className="home-art" />
      </header>
      <section className="home-steps" aria-labelledby="home-steps-title">
        <h2 id="home-steps-title">Cómo pedir</h2>
        <ol>
          <li>
            <span aria-hidden="true">1</span>
            <div><h3>Elige tu campus</h3><p>Encuentra los productos de tu cafetería.</p></div>
          </li>
          <li>
            <span aria-hidden="true">2</span>
            <div><h3>Arma tu pedido</h3><p>Agrega lo que quieras y paga en línea.</p></div>
          </li>
          <li>
            <span aria-hidden="true">3</span>
            <div><h3>Retira en caja</h3><p>Revisa Mis Compras y muestra tu código de retiro.</p></div>
          </li>
        </ol>
      </section>
      <PopularProducts />
    </section>
  );
}
