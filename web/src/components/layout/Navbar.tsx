import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { useAuth } from '../../hooks/useAuth';
import { CART_UPDATED_EVENT, readCartItems } from '../../services/catalog';
import { useSelectedCampusId } from '../../services/selectedCampus';
import type { UserRole } from '../../utils/jwt';
import './Navbar.css';

const staffPanels: Partial<Record<UserRole, { path: string; label: string }>> = {
  CAJERO: { path: '/cajero', label: 'Panel Cajero' },
  ADMIN_CAFETERIA: { path: '/admin', label: 'Panel Administración' },
  SUPER_ADMIN: { path: '/superadmin', label: 'Panel Superadministrador' },
};

function countCartItems() {
  return readCartItems().reduce((total, item) => total + item.quantity, 0);
}

export function Navbar() {
  const { isLoggedIn, isLoading, role, logout } = useAuth();
  const navigate = useNavigate();
  const campusId = useSelectedCampusId();
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const accountButton = useRef<HTMLElement>(null);
  const [cartQuantity, setCartQuantity] = useState(countCartItems);
  const staffPanel = isLoggedIn && role ? staffPanels[role] : undefined;

  useEffect(() => {
    const refreshCartQuantity = () => setCartQuantity(countCartItems());
    window.addEventListener(CART_UPDATED_EVENT, refreshCartQuantity);
    window.addEventListener('storage', refreshCartQuantity);
    return () => {
      window.removeEventListener(CART_UPDATED_EVENT, refreshCartQuantity);
      window.removeEventListener('storage', refreshCartQuantity);
    };
  }, []);

  useEffect(() => {
    const menu = accountMenu.current;
    if (!isLoggedIn || !menu) return;

    // Al hacer clic, algunos navegadores quitan el foco sin enfocar la acción elegida.
    const dismissFromOutside = (event: Event) => {
      if (menu.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false;
      }
    };

    document.addEventListener('pointerdown', dismissFromOutside);
    document.addEventListener('focusin', dismissFromOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissFromOutside);
      document.removeEventListener('focusin', dismissFromOutside);
    };
  }, [isLoggedIn]);

  function closeAccountMenu() {
    if (accountMenu.current) accountMenu.current.open = false;
  }

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link className="site-brand" to={staffPanel?.path ?? '/'}>
          <span className="site-brand-mascot" aria-hidden="true">
            <img src="/brand/mascota-cafe-mini.webp" alt="" />
          </span>
          <span>CloudCoffee<span className="site-brand-period">.</span></span>
        </Link>

        <nav className="site-navigation" aria-label="Navegación principal">
          {staffPanel ? (
            <NavLink to={staffPanel.path}>{staffPanel.label}</NavLink>
          ) : (
            <>
              <NavLink to="/catalogo">Catálogo</NavLink>
              {isLoggedIn && role === 'CLIENTE' && <NavLink to="/compras">Mis Compras</NavLink>}
              <NavLink to="/carrito" aria-label={`Carrito, ${cartQuantity} ${cartQuantity === 1 ? 'producto' : 'productos'}`}>
                Carrito <span className="site-cart-quantity" aria-hidden="true">{cartQuantity}</span>
              </NavLink>
            </>
          )}
        </nav>

        <div className="site-header-actions">
          {!staffPanel && (
            <NavLink className="site-campus-link" to={campusId ? '/campus/cambiar' : '/campus'} end>
              {campusId ? 'Cambiar campus' : 'Elegir campus'}
            </NavLink>
          )}
          {isLoggedIn ? (
            <details
              className="site-account"
              ref={accountMenu}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  closeAccountMenu();
                  accountButton.current?.focus();
                }
              }}
            >
              <summary ref={accountButton}>Cuenta</summary>
              <div className="site-account-links">
                <Link to="/perfil" onClick={closeAccountMenu}>Mi Perfil</Link>
                {staffPanel && <Link to="/catalogo" onClick={closeAccountMenu}>Ver catálogo</Link>}
                <button type="button" onClick={() => {
                  closeAccountMenu();
                  logout();
                  navigate('/login');
                }}>Cerrar Sesión</button>
              </div>
            </details>
          ) : !isLoading && (
            <div className="site-session-links">
              <Link to="/registro" className="site-register-link">Registrarse</Link>
              <Link to="/login" className="site-sign-in">Iniciar Sesión</Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
