import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { AuthShell, PasswordInput } from '../components/AuthShell';
import { useAuth } from '../hooks/useAuth';
import { ApiRequestError, request } from '../services/httpClient';
import { collectUnmappedErrorMessages, EMAIL_REGEX, extractFieldErrors } from '../utils/formValidation';
import { decodeSessionToken, type UserRole } from '../utils/jwt';

interface LoginResponse {
  accessToken: string;
  refreshToken: string;
}

type LoginField = 'email' | 'password';
type LoginFieldErrors = Partial<Record<LoginField, string>>;

function defaultRouteForRole(role: UserRole | undefined): string {
  switch (role) {
    case 'CAJERO':
      return '/cajero';
    case 'ADMIN_CAFETERIA':
      return '/admin';
    case 'SUPER_ADMIN':
      return '/superadmin';
    default:
      return '/';
  }
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();

  const [formData, setFormData] = useState({
    email: '',
    password: '',
  });

  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [unverifiedEmail, setUnverifiedEmail] = useState('');

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const field = e.target.name as LoginField;
    setFormData((current) => ({ ...current, [field]: e.target.value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setErrorMsg('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setUnverifiedEmail('');

    const trimmedEmail = formData.email.trim();
    const errors: LoginFieldErrors = {};

    if (!trimmedEmail) {
      errors.email = 'Ingresa tu correo electrónico.';
    } else if (!EMAIL_REGEX.test(trimmedEmail)) {
      errors.email = 'Ingresa un correo electrónico válido.';
    }

    if (!formData.password) {
      errors.password = 'Ingresa tu contraseña.';
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setIsLoading(true);

    try {
      const response = await request<LoginResponse>('/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: trimmedEmail,
          password: formData.password,
        }),
      });

      login(response.accessToken, response.refreshToken);

      const state = location.state as { from?: { pathname?: string; search?: string } } | null;
      const fromPath = state?.from?.pathname;
      const fromSearch = state?.from?.search;
      const search = fromSearch?.startsWith('?') ? fromSearch : '';
      const session = decodeSessionToken(response.accessToken);
      const defaultPath = defaultRouteForRole(session?.role);

      const returnTo =
        fromPath?.startsWith('/') && !fromPath.startsWith('//') && fromPath !== '/login'
          ? { pathname: fromPath, search }
          : defaultPath;
      navigate(returnTo, { replace: true });
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.type === '/problems/cuenta-no-verificada' || error.status === 403) {
          setErrorMsg('Tu cuenta no ha sido verificada. Revisa tu correo electrónico con las instrucciones.');
          setUnverifiedEmail(trimmedEmail);
        } else if (error.type === '/problems/credenciales-invalidas' || error.status === 401) {
          setErrorMsg('Credenciales incorrectas. Verifica tu correo y contraseña.');
        } else if (error.errors.length > 0) {
          const mapped = extractFieldErrors(error, { email: 'email', password: 'password' });
          setFieldErrors(mapped);
          const unmapped = collectUnmappedErrorMessages(error, ['email', 'password']);
          if (Object.keys(mapped).length > 0) {
            setErrorMsg(unmapped.join(' '));
          } else {
            setErrorMsg(unmapped.join(' ') || error.detail || 'Ocurrió un error al iniciar sesión. Inténtalo de nuevo.');
          }
        } else {
          setErrorMsg(error.detail || 'Ocurrió un error al iniciar sesión. Inténtalo de nuevo.');
        }
      } else {
        setErrorMsg('Error de conexión al servidor.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell>
      {location.state?.accountDeleted === true && (
        <p className="profile-message profile-message--success" role="status">
          Tu cuenta fue eliminada. Ya no puedes iniciar sesión con ella.
        </p>
      )}
      {location.state?.passwordChanged === true && (
        <p className="profile-message profile-message--success" role="status">
          Tu contraseña fue actualizada. Inicia sesión con tu nueva contraseña.
        </p>
      )}

      {errorMsg && (
        <div className="auth-message auth-message--error" role="alert">
          {errorMsg}
          {unverifiedEmail && (
            <p>
              <Link to={`/verificar-correo?email=${encodeURIComponent(unverifiedEmail)}`}>
                Reenviar correo de verificación
              </Link>
            </p>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="auth-form">
        <div className="auth-field">
          <label htmlFor="email">
            Correo Institucional
          </label>
          <input
            type="email"
            id="email"
            name="email"
            autoComplete="email"
            value={formData.email}
            onChange={handleChange}
            required
            placeholder="ejemplo@alu.uct.cl"
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
          />
          {fieldErrors.email && (
            <p id="login-email-error" className="auth-field-error" role="alert">
              {fieldErrors.email}
            </p>
          )}
        </div>

        <div className="auth-field">
          <label htmlFor="password">
            Contraseña
          </label>
          <PasswordInput
            id="password"
            name="password"
            autoComplete="current-password"
            value={formData.password}
            onChange={handleChange}
            required
            aria-invalid={Boolean(fieldErrors.password)}
            aria-describedby={fieldErrors.password ? 'login-password-error' : undefined}
          />
          {fieldErrors.password && (
            <p id="login-password-error" className="auth-field-error" role="alert">
              {fieldErrors.password}
            </p>
          )}
        </div>

        <Link className="auth-recovery" to={`/recuperar-contrasena?email=${encodeURIComponent(formData.email.trim())}`}>
          ¿Olvidaste tu contraseña?
        </Link>

        <button type="submit" className="btn-primary auth-submit" disabled={isLoading}>
          {isLoading ? 'Iniciando sesión…' : 'Iniciar Sesión'}
        </button>
      </form>
    </AuthShell>
  );
}
