import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { ApiRequestError } from '../services/httpClient';
import { getPickupCode, pickupCodeEnabled, pickupStatusMessage, type PickupCode as Code } from '../services/pickup';
import type { PurchaseOrder } from '../services/purchases';

type Order = PurchaseOrder & { entregadoAt?: string | null };

const fecha = (iso?: string | null) => iso ? new Date(iso).toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' }) : '';

/**
 * INT2-89: muestra al propietario el código de retiro que emite Order, como QR y como texto para ingreso
 * manual. Solo lo pide con la orden lista y vigente; lo retira de pantalla al entregar, vencer o cancelar
 * (la compra se recarga por eventos, reconexión o foco y este componente reacciona al nuevo estado).
 * El código no se guarda en el navegador.
 */
export function PickupCode({ order, onStale }: { order: Order; onStale: () => void }) {
  const [code, setCode] = useState<Code | null>(null);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const enabled = pickupCodeEnabled(order);
  const stale = useRef(onStale);
  stale.current = onStale;

  useEffect(() => {
    setCode(null); setMessage('');
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    getPickupCode(order.ordenId, controller.signal)
      .then(fresh => {
        if (controller.signal.aborted) return;
        if (Date.parse(fresh.expiraAt) <= Date.now()) { setMessage('El plazo de retiro terminó.'); stale.current(); return; }
        setCode(fresh);
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiRequestError && cause.status === 409) {
          // Entregada, vencida o ya no lista: Order manda; se actualiza la compra para mostrar el estado real.
          setMessage(cause.detail); stale.current();
        } else if (cause instanceof ApiRequestError && [401, 403, 404].includes(cause.status ?? 0)) {
          setMessage('No tienes acceso al código de esta orden.');
        } else {
          setMessage('No se pudo obtener el código de retiro.');
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [order.ordenId, order.estado, order.version, enabled, attempt]);

  // Al llegar el vencimiento se retira el código sin esperar un evento y se relee la compra.
  useEffect(() => {
    if (!code) return;
    const restante = Date.parse(code.expiraAt) - Date.now();
    const timer = setTimeout(() => { setCode(null); setMessage('El plazo de retiro terminó.'); stale.current(); },
      Math.max(0, Math.min(restante, 2_147_000_000)));
    return () => clearTimeout(timer);
  }, [code]);

  const svg = useMemo(() => code ? qrPath(code.codigo) : null, [code]);

  if (!enabled) {
    return <div className="pickup-code pickup-code-off" aria-live="polite">
      <p>{pickupStatusMessage(order)}</p>
      {order.estado === 'entregado' && order.entregadoAt && <p>Entregado el {fecha(order.entregadoAt)}.</p>}
    </div>;
  }
  return <div className="pickup-code" aria-live="polite">
    <h3>Código de retiro</h3>
    {loading && !code && <p role="status">Cargando código de retiro…</p>}
    {code && svg && <>
      <svg className="pickup-qr" role="img" aria-label="Código QR de retiro" viewBox={`0 0 ${svg.size} ${svg.size}`}
        shapeRendering="crispEdges"><rect width={svg.size} height={svg.size} fill="#fff" /><path d={svg.path} fill="#000" /></svg>
      <p>Muéstralo en la caja de <strong>{order.cafeteriaNombre}</strong>.</p>
      <p className="pickup-expira">Válido hasta <time dateTime={code.expiraAt}>{fecha(code.expiraAt)}</time></p>
      <details className="pickup-manual"><summary>Ingreso manual</summary>
        <code aria-label="Código para ingreso manual">{code.codigo}</code>
      </details>
    </>}
    {message && <p role="alert">{message}</p>}
    {!code && !loading && message && enabled && <button type="button" className="checkout-secondary"
      onClick={() => setAttempt(n => n + 1)}>Reintentar</button>}
  </div>;
}

/** El QR contiene exactamente el token del servidor, sin datos de la orden ni del estado. */
function qrPath(token: string): { size: number; path: string } {
  const qr = qrcode(0, 'M');
  qr.addData(token, 'Byte');
  qr.make();
  const modules = qr.getModuleCount();
  const margen = 4;
  let path = '';
  for (let fila = 0; fila < modules; fila++) {
    for (let col = 0; col < modules; col++) {
      if (qr.isDark(fila, col)) path += `M${col + margen} ${fila + margen}h1v1h-1z`;
    }
  }
  return { size: modules + margen * 2, path };
}
