import { useState } from 'react';
import { Link } from 'react-router';
import { PickupValidationPanel } from '../components/cashier/PickupValidationPanel';
import { useAuth } from '../hooks/useAuth';
import './CashierOrdersPage.css';

export function CashierPickupValidationPage() {
  const { role, cafeteriaId, userId } = useAuth();
  const [revokedSessionKey, setRevokedSessionKey] = useState<string | null>(null);

  if (role !== 'CAJERO') {
    return (
      <section className="cashier-orders-page">
        <section className="cashier-feedback-card cashier-feedback-card--error" role="alert">
          <h1>Acceso restringido</h1>
          <p>Solo un cajero autorizado puede validar códigos de retiro.</p>
        </section>
      </section>
    );
  }

  const trimmedCafeteriaId = cafeteriaId?.trim() ?? '';
  if (!trimmedCafeteriaId) {
    return (
      <section className="cashier-orders-page">
        <section className="cashier-feedback-card" role="status">
          <h1>Personal sin cafetería asignada</h1>
          <p>
            Tu cuenta de cajero no tiene una cafetería asignada. No es posible validar retiros hasta
            contar con una asignación vigente.
          </p>
        </section>
      </section>
    );
  }

  const sessionKey = `${userId ?? ''}:${trimmedCafeteriaId}`;
  const accessRevoked = revokedSessionKey === sessionKey;

  return (
    <section className="cashier-orders-page role-workspace" aria-labelledby="cashier-pickup-title">
      <header className="cashier-orders-header role-banner">
        <div>
          <h1 id="cashier-pickup-title">Validar retiro por QR o código</h1>
          <p className="cashier-orders-subtitle">Escanea el QR o ingresa el código para confirmar la entrega.</p>
        </div>
        {!accessRevoked && <Link className="role-banner-action" to="/cajero">Volver al panel de cajero</Link>}
      </header>

      {!accessRevoked && (
        <nav className="cashier-workspace-tools cashier-workspace-links" aria-label="Operación de caja">
          <Link className="cashier-sync-button" to="/cajero/no-retirados">Pedidos no retirados</Link>
          <Link className="cashier-sync-button" to="/cajero/inventario">Inventario y stock</Link>
        </nav>
      )}

      <PickupValidationPanel
        key={sessionKey}
        cafeteriaId={trimmedCafeteriaId}
        headingLevel="h2"
        onAccessRevoked={() => setRevokedSessionKey(sessionKey)}
      />
    </section>
  );
}
