import { Link } from 'react-router';
import { BrandArt } from '../components/BrandArt';

export function NotFoundPage() {
  return (
    <section className="not-found" aria-labelledby="not-found-title">
      <BrandArt />
      <h1 id="not-found-title">Página no encontrada</h1>
      <p>La dirección puede haber cambiado o estar incompleta.</p>
      <Link to="/" className="btn-primary">Volver al inicio</Link>
    </section>
  );
}
