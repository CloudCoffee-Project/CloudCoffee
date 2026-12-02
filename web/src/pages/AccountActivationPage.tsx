import { useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { activateInvitedAccount } from '../services/accountActivation';
import { ApiRequestError } from '../services/httpClient';
import { extractFieldErrors } from '../utils/formValidation';
import './PasswordRecoveryPage.css';

type ActivationState =
  | { status: 'idle' | 'loading' | 'success' }
  | { status: 'invalid' | 'error'; message: string };

type ActivationField = 'password' | 'confirmation';
type ActivationFieldErrors = Partial<Record<ActivationField, string>>;

function ActivationForm({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [fieldErrors, setFieldErrors] = useState<ActivationFieldErrors>({});
  const [state, setState] = useState<ActivationState>({ status: 'idle' });
  const submitting = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || state.status === 'success' || state.status === 'invalid') return;

    const errors: ActivationFieldErrors = {};
    if (!password.trim() || password.length < 8 || password.length > 72) {
      errors.password = 'La contraseña debe tener entre 8 y 72 caracteres y no puede contener solo espacios.';
    }
    if (!confirmation) {
      errors.confirmation = 'Confirma tu contraseña.';
    } else if (confirmation !== password) {
      errors.confirmation = 'Las contraseñas no coinciden.';
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setState({ status: 'idle' });
      return;
    }

    submitting.current = true;
    setState({ status: 'loading' });
    try {
      await activateInvitedAccount(token, password);
      setPassword('');
      setConfirmation('');
      setFieldErrors({});
      setState({ status: 'success' });
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.type?.endsWith('/token-activacion-invalido') || error.code === 'TOKEN_ACTIVACION_INVALIDO') {
          setPassword('');
          setConfirmation('');
          setFieldErrors({});
          setState({
            status: 'invalid',
            message: 'El enlace de activación es inválido, expiró o ya fue utilizado. Solicita una nueva invitación al administrador.',
          });
        } else if (error.status === 409 || error.code === 'ESTADO_INVALIDO') {
          setState({
            status: 'error',
            message: error.detail || 'Esta cuenta fue desactivada o dada de baja y no puede activarse.',
          });
        } else if (error.errors.length > 0) {
          const mapped = extractFieldErrors(error, { password: 'password' });
          setFieldErrors(mapped);
          if (Object.keys(mapped).length > 0) {
            setState({ status: 'idle' });
          } else {
            setState({ status: 'error', message: error.errors.map((e) => e.message).join(' ') });
          }
        } else {
          setState({
            status: 'error',
            message: error.detail || 'No se pudo activar tu cuenta. Inténtalo nuevamente.',
          });
        }
      } else {
        setState({ status: 'error', message: 'No se pudo activar tu cuenta. Inténtalo nuevamente.' });
      }
    } finally {
      submitting.current = false;
    }
  }

  if (state.status === 'success') {
    return (
      <>
        <p className="password-message password-message--success" role="status">
          Tu cuenta fue activada y tu correo quedó verificado. Ya puedes iniciar sesión.
        </p>
        <Link className="btn-primary password-action" to="/login">
          Iniciar sesión
        </Link>
      </>
    );
  }

  if (state.status === 'invalid') {
    return (
      <>
        <p className="password-message password-message--error" role="alert">
          {state.message}
        </p>
        <Link className="password-link" to="/login">
          Ir a iniciar sesión
        </Link>
      </>
    );
  }

  return (
    <>
      <p className="password-intro">Define tu contraseña para activar tu cuenta en CloudCoffee.</p>
      <form className="password-form" onSubmit={handleSubmit} noValidate aria-busy={state.status === 'loading'}>
        <label htmlFor="activation-password">Nueva contraseña</label>
        <input
          id="activation-password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={72}
          required
          aria-invalid={Boolean(fieldErrors.password)}
          aria-describedby={fieldErrors.password ? 'activation-password-error' : 'activation-password-requirements'}
          disabled={state.status === 'loading'}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            setFieldErrors((current) => ({ ...current, password: undefined, confirmation: undefined }));
            if (state.status === 'error') setState({ status: 'idle' });
          }}
        />
        <p id="activation-password-requirements" className="password-hint">
          Usa entre 8 y 72 caracteres.
        </p>
        {fieldErrors.password && (
          <p id="activation-password-error" className="password-field-error" role="alert">
            {fieldErrors.password}
          </p>
        )}

        <label htmlFor="activation-confirmation">Confirmar contraseña</label>
        <input
          id="activation-confirmation"
          name="confirmation"
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={72}
          required
          aria-invalid={Boolean(fieldErrors.confirmation)}
          aria-describedby={fieldErrors.confirmation ? 'activation-confirmation-error' : undefined}
          disabled={state.status === 'loading'}
          value={confirmation}
          onChange={(event) => {
            setConfirmation(event.target.value);
            setFieldErrors((current) => ({ ...current, confirmation: undefined }));
            if (state.status === 'error') setState({ status: 'idle' });
          }}
        />
        {fieldErrors.confirmation && (
          <p id="activation-confirmation-error" className="password-field-error" role="alert">
            {fieldErrors.confirmation}
          </p>
        )}

        <button type="submit" className="btn-primary" disabled={state.status === 'loading'}>
          {state.status === 'loading' ? 'Activando…' : 'Activar cuenta'}
        </button>
      </form>
      {state.status === 'loading' && (
        <p className="password-message" role="status">
          Activando tu cuenta…
        </p>
      )}
      {state.status === 'error' && (
        <p className="password-message password-message--error" role="alert">
          {state.message}
        </p>
      )}
      <Link className="password-link" to="/login">
        Volver a iniciar sesión
      </Link>
    </>
  );
}

export function AccountActivationPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token')?.trim() ?? '';

  return (
    <section className="password-page" aria-labelledby="activation-title">
      <h1 id="activation-title">Activar cuenta</h1>
      {token ? (
        <ActivationForm key={token} token={token} />
      ) : (
        <>
          <p className="password-message password-message--error" role="alert">
            Falta el token de activación. Abre el enlace recibido por correo o solicita una nueva invitación al administrador.
          </p>
          <Link className="password-link" to="/login">
            Volver a iniciar sesión
          </Link>
        </>
      )}
    </section>
  );
}
