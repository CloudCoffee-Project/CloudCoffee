import { useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { BrandArt } from './BrandArt';
import { UctLogoLink } from './UctLogoLink';

export function AuthShell({ children, register = false }: { children: ReactNode; register?: boolean }) {
  return (
    <section className="auth-shell" aria-labelledby="auth-title">
      <div className="auth-form-content">
        <div className="auth-top">
          <Link className="auth-back" to="/"><span aria-hidden="true">←</span> Volver al inicio</Link>
          <UctLogoLink />
        </div>
        <header className="auth-intro">
          <h1 id="auth-title">{register ? 'Crear una cuenta' : 'Iniciar Sesión'}</h1>
          <p>{register ? 'Regístrate con tu correo institucional UCT.' : 'Accede con tu correo institucional UCT.'}</p>
        </header>
        {children}
        <p className="auth-switch">
          {register ? '¿Ya tienes cuenta?' : '¿Primera vez en CloudCoffee?'}{' '}
          <Link to={register ? '/login' : '/registro'}>{register ? 'Iniciar sesión' : 'Crear una cuenta'}</Link>
        </p>
      </div>

      <aside className="auth-brand">
        <h2>{register ? 'Pide antes, retira sin filas.' : 'Tu café te está esperando.'}</h2>
        <BrandArt className="auth-mascot" />
      </aside>
    </section>
  );
}

type PasswordInputProps = Omit<ComponentPropsWithoutRef<'input'>, 'type'> & { toggleLabel?: string };

export function PasswordInput({ toggleLabel = 'contraseña', ...input }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="auth-password">
      <input {...input} type={visible ? 'text' : 'password'} autoCapitalize="none" spellCheck={false} />
      <button
        type="button"
        disabled={input.disabled}
        aria-label={`${visible ? 'Ocultar' : 'Mostrar'} ${toggleLabel}`}
        onClick={() => setVisible(current => !current)}
      >
        {visible ? 'Ocultar' : 'Mostrar'}
      </button>
    </div>
  );
}
