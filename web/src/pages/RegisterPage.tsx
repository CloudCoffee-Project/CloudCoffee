import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AuthShell, PasswordInput } from '../components/AuthShell';
import { ApiRequestError, request } from '../services/httpClient';
import {
  collectUnmappedErrorMessages,
  EMAIL_REGEX,
  extractFieldErrors,
  PHONE_FORMAT_MESSAGE,
  PHONE_REGEX,
} from '../utils/formValidation';

interface RegisterFormData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  password: string;
  confirmPassword: string;
}

type RegisterField = keyof RegisterFormData;
type RegisterFieldErrors = Partial<Record<RegisterField, string>>;

const INITIAL_FORM_DATA: RegisterFormData = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  password: '',
  confirmPassword: '',
};

const BACKEND_FIELD_MAP: Record<string, RegisterField> = {
  nombre: 'firstName',
  apellido: 'lastName',
  email: 'email',
  telefono: 'phone',
  password: 'password',
};

function validateRegisterForm(formData: RegisterFormData): RegisterFieldErrors {
  const errors: RegisterFieldErrors = {};
  const firstName = formData.firstName.trim();
  const lastName = formData.lastName.trim();
  const email = formData.email.trim();
  const phone = formData.phone.trim();

  if (!firstName) {
    errors.firstName = 'El nombre es obligatorio.';
  } else if (firstName.length > 100) {
    errors.firstName = 'El nombre no puede superar los 100 caracteres.';
  }

  if (!lastName) {
    errors.lastName = 'El apellido es obligatorio.';
  } else if (lastName.length > 100) {
    errors.lastName = 'El apellido no puede superar los 100 caracteres.';
  }

  if (!email) {
    errors.email = 'El correo es obligatorio.';
  } else if (!EMAIL_REGEX.test(email)) {
    errors.email = 'Ingresa un correo electrónico válido.';
  }

  if (!phone) {
    errors.phone = 'El teléfono es obligatorio.';
  } else if (!PHONE_REGEX.test(phone)) {
    errors.phone = PHONE_FORMAT_MESSAGE;
  }

  if (!formData.password.trim() || formData.password.length < 8) {
    errors.password = 'La contraseña debe tener al menos 8 caracteres y no puede contener solo espacios.';
  }

  if (!formData.confirmPassword) {
    errors.confirmPassword = 'Confirma tu contraseña.';
  } else if (formData.confirmPassword !== formData.password) {
    errors.confirmPassword = 'Las contraseñas no coinciden.';
  }

  return errors;
}

export function RegisterPage() {
  const [formData, setFormData] = useState<RegisterFormData>(INITIAL_FORM_DATA);
  const [fieldErrors, setFieldErrors] = useState<RegisterFieldErrors>({});
  const [isLoading, setIsLoading] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [registeredEmail, setRegisteredEmail] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const field = e.target.name as RegisterField;
    setFormData((current) => ({ ...current, [field]: e.target.value }));
    setFieldErrors((current) => ({
      ...current,
      [field]: undefined,
      ...(field === 'password' ? { confirmPassword: undefined } : {}),
    }));
    setErrorMsg('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    const validationErrors = validateRegisterForm(formData);
    setFieldErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      setErrorMsg('Revisa los campos marcados antes de continuar.');
      return;
    }

    const trimmedFirstName = formData.firstName.trim();
    const trimmedLastName = formData.lastName.trim();
    const trimmedEmail = formData.email.trim();
    const trimmedPhone = formData.phone.trim();

    setIsLoading(true);

    try {
      await request('/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nombre: trimmedFirstName,
          apellido: trimmedLastName,
          email: trimmedEmail,
          telefono: trimmedPhone,
          password: formData.password,
        }),
      });

      setSuccessMsg(
        '¡Cuenta creada exitosamente! Por favor revisa tu bandeja de entrada para verificar tu correo antes de iniciar sesión.',
      );
      setRegisteredEmail(trimmedEmail);
      setFieldErrors({});
      setFormData(INITIAL_FORM_DATA);
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.status === 409 || error.type === '/problems/email-ya-registrado') {
          setFieldErrors({ email: 'Ese correo ya se encuentra registrado.' });
          setErrorMsg('Ese correo ya se encuentra registrado. Intenta iniciar sesión o usa otro correo.');
        } else if (error.errors.length > 0) {
          const mapped = extractFieldErrors(error, BACKEND_FIELD_MAP);
          setFieldErrors(mapped);
          const unmapped = collectUnmappedErrorMessages(error, Object.keys(BACKEND_FIELD_MAP));
          if (Object.keys(mapped).length > 0) {
            setErrorMsg(unmapped.join(' ') || 'Revisa los campos marcados antes de continuar.');
          } else {
            setErrorMsg(unmapped.join(' ') || error.detail || 'Ocurrió un error al registrar el cliente. Inténtalo de nuevo.');
          }
        } else {
          setErrorMsg(error.detail || 'Ocurrió un error al registrar el cliente. Inténtalo de nuevo.');
        }
      } else {
        setErrorMsg('Error de conexión al servidor.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell register>
      {successMsg && (
        <div className="auth-message auth-message--success" role="status">
          {successMsg}
          <p>
            ¿No recibiste el correo?{' '}
            <Link to={`/verificar-correo?email=${encodeURIComponent(registeredEmail)}`}>
              Solicitar un nuevo enlace
            </Link>
          </p>
        </div>
      )}

      {errorMsg && (
        <div className="auth-message auth-message--error" role="alert">
          {errorMsg}
        </div>
      )}

      {!successMsg && (
        <form onSubmit={handleSubmit} noValidate className="auth-form">
          <div className="auth-name-fields">
            <div className="auth-field">
              <label htmlFor="firstName">
                Nombre *
              </label>
              <input
                type="text"
                id="firstName"
                name="firstName"
                autoComplete="given-name"
                value={formData.firstName}
                onChange={handleChange}
                maxLength={100}
                required
                aria-invalid={Boolean(fieldErrors.firstName)}
                aria-describedby={fieldErrors.firstName ? 'register-firstName-error' : undefined}
              />
              {fieldErrors.firstName && (
                <p id="register-firstName-error" className="auth-field-error" role="alert">
                  {fieldErrors.firstName}
                </p>
              )}
            </div>
            <div className="auth-field">
              <label htmlFor="lastName">
                Apellido *
              </label>
              <input
                type="text"
                id="lastName"
                name="lastName"
                autoComplete="family-name"
                value={formData.lastName}
                onChange={handleChange}
                maxLength={100}
                required
                aria-invalid={Boolean(fieldErrors.lastName)}
                aria-describedby={fieldErrors.lastName ? 'register-lastName-error' : undefined}
              />
              {fieldErrors.lastName && (
                <p id="register-lastName-error" className="auth-field-error" role="alert">
                  {fieldErrors.lastName}
                </p>
              )}
            </div>
          </div>

          <div className="auth-field">
            <label htmlFor="email">
              Correo Institucional *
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
              aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
            />
            {fieldErrors.email && (
              <p id="register-email-error" className="auth-field-error" role="alert">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <div className="auth-field">
            <label htmlFor="phone">
              Teléfono *
            </label>
            <input
              type="tel"
              id="phone"
              name="phone"
              autoComplete="tel"
              value={formData.phone}
              onChange={handleChange}
              required
              placeholder="+56 9 1234 5678"
              aria-invalid={Boolean(fieldErrors.phone)}
              aria-describedby={fieldErrors.phone ? 'register-phone-error' : 'register-phone-hint'}
            />
            <p id="register-phone-hint" className="auth-field-hint">
              Ej. +56 9 1234 5678
            </p>
            {fieldErrors.phone && (
              <p id="register-phone-error" className="auth-field-error" role="alert">
                {fieldErrors.phone}
              </p>
            )}
          </div>

          <div className="auth-field">
            <label htmlFor="password">
              Contraseña *
            </label>
            <PasswordInput
              id="password"
              name="password"
              autoComplete="new-password"
              value={formData.password}
              onChange={handleChange}
              required
              minLength={8}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'register-password-error' : 'register-password-hint'}
            />
            <p id="register-password-hint" className="auth-field-hint">
              Usa al menos 8 caracteres.
            </p>
            {fieldErrors.password && (
              <p id="register-password-error" className="auth-field-error" role="alert">
                {fieldErrors.password}
              </p>
            )}
          </div>

          <div className="auth-field">
            <label htmlFor="confirmPassword">
              Confirmar contraseña *
            </label>
            <PasswordInput
              id="confirmPassword"
              name="confirmPassword"
              autoComplete="new-password"
              value={formData.confirmPassword}
              onChange={handleChange}
              required
              minLength={8}
              aria-invalid={Boolean(fieldErrors.confirmPassword)}
              aria-describedby={fieldErrors.confirmPassword ? 'register-confirmPassword-error' : undefined}
              toggleLabel="confirmación de contraseña"
            />
            {fieldErrors.confirmPassword && (
              <p id="register-confirmPassword-error" className="auth-field-error" role="alert">
                {fieldErrors.confirmPassword}
              </p>
            )}
          </div>

          <button type="submit" className="btn-primary auth-submit" disabled={isLoading}>
            {isLoading ? 'Creando cuenta…' : 'Registrarse'}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
