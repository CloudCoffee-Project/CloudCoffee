import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import './AccountPanel.css';

export function AccountPanel({ title, backTo = '/login', backLabel = 'Volver a iniciar sesión', children }: {
  title: string;
  backTo?: string;
  backLabel?: string;
  children: ReactNode;
}) {
  const titleId = useId();

  return (
    <section className="account-panel" aria-labelledby={titleId}>
      <div className="account-panel-top">
        <Link className="account-back-link" to={backTo}><span aria-hidden="true">←</span> {backLabel}</Link>
        <img className="account-mark" src="/brand/favicon.png" alt="" width={44} height={44} />
      </div>
      <h1 id={titleId}>{title}</h1>
      {children}
    </section>
  );
}
