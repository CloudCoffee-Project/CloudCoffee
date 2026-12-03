import { startTransition, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../hooks/useAuth';
import { clearCartItems } from '../services/catalog';
import { ApiRequestError } from '../services/httpClient';
import { deleteOwnAccount } from '../services/profile';
import { clearCheckoutData } from '../services/purchases';
import { clearSelectedCampus } from '../services/selectedCampus';
import { decodeSessionToken } from '../utils/jwt';

export function DeleteAccountSection({ userId }: { userId: string }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !password.trim()) return;
    const tokenAtSubmit = localStorage.getItem('accessToken');
    const sessionAtSubmit = decodeSessionToken(tokenAtSubmit);
    if (sessionAtSubmit && sessionAtSubmit.userId !== userId) {
      setError('La cuenta activa cambió. Vuelve a abrir el perfil antes de solicitar la baja.');
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await deleteOwnAccount(password);
    } catch (cause) {
      setError(
        cause instanceof ApiRequestError
          ? cause.errors[0]?.message || cause.detail
          : 'No se pudo confirmar la baja. Puedes reintentar.',
      );
      return;
    } finally {
      submitting.current = false;
      setBusy(false);
    }

    // La baja puede terminar después de haber cambiado de cuenta en otra pestaña.
    const token = localStorage.getItem('accessToken');
    if (token && token !== tokenAtSubmit && decodeSessionToken(token)?.userId !== userId) return;
    clearCartItems();
    clearCheckoutData();
    clearSelectedCampus();
    startTransition(() => {
      logout();
      navigate('/login', { replace: true, state: { accountDeleted: true } });
    });
  }

  return (
    <section className="profile-delete" aria-labelledby="delete-account-heading">
      <h2 id="delete-account-heading">Eliminar mi cuenta</h2>
      {confirming ? (
        <form className="profile-form" aria-label="Confirmar baja" aria-busy={busy} onSubmit={confirm}>
          <p>Perderás el acceso a tu cuenta. Se conservará el historial de compras con tus datos personales anonimizados.
            Si tienes compras abiertas, deberás esperar a que se cierren antes de volver a solicitar la baja.</p>
          <div className="profile-field">
            <label htmlFor="delete-password">Contraseña actual</label>
            <input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={72}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'delete-password-error' : undefined}
              value={password}
              disabled={busy}
              onChange={(event) => {
                setPassword(event.target.value);
                setError('');
              }}
            />
          </div>
          {error && (
            <p id="delete-password-error" role="alert" className="profile-message profile-message--error">
              {error}
            </p>
          )}
          <button type="submit" className="btn-primary" disabled={busy || !password.trim()}>
            {busy ? 'Solicitando baja…' : 'Confirmar eliminación'}
          </button>
          <button type="button" className="btn-outline" disabled={busy} onClick={() => {
            setPassword('');
            setError('');
            setConfirming(false);
          }}>Cancelar</button>
        </form>
      ) : (
        <button type="button" className="btn-outline profile-delete-action" onClick={() => setConfirming(true)}>Eliminar mi cuenta</button>
      )}
    </section>
  );
}
