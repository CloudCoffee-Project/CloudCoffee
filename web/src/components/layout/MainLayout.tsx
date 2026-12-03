import { Outlet } from 'react-router';
import { Navbar } from './Navbar';
import { Footer } from './Footer';

export function MainLayout() {
  return (
    <div className="layout-wrapper">
      <a className="site-skip-link" href="#contenido-principal">Ir al contenido</a>
      <Navbar />

      <main className="main-content" id="contenido-principal" tabIndex={-1}>
        <Outlet />
      </main>

      <Footer />
    </div>
  );
}
