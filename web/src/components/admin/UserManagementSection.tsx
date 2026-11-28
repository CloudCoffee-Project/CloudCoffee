import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  ADMIN_USER_ROLE_LABELS,
  ADMIN_USER_STATE_LABELS,
  type AdminUser,
  type AdminUserPage,
  type AdminUserRole,
  type AdminUserState,
  formatAdminUserError,
  listAdminUsers,
} from '../../services/adminUsers';

interface UserManagementSectionProps {
  panelRole: 'ADMIN_CAFETERIA' | 'SUPER_ADMIN';
  currentUserId: string | null;
  cafeteriaId: string | null;
}

interface Filters {
  q: string;
  rol: '' | AdminUserRole;
  estado: '' | AdminUserState;
}

const EMPTY_PAGE: AdminUserPage = {
  content: [],
  number: 0,
  size: 20,
  totalElements: 0,
  totalPages: 0,
  first: true,
  last: true,
  empty: true,
};

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('es-CL', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function UserManagementSection({
  panelRole,
  currentUserId,
  cafeteriaId,
}: UserManagementSectionProps) {
  const isSuperAdmin = panelRole === 'SUPER_ADMIN';
  const [draftFilters, setDraftFilters] = useState<Filters>({ q: '', rol: '', estado: '' });
  const [filters, setFilters] = useState<Filters>({ q: '', rol: '', estado: '' });
  const [pageNumber, setPageNumber] = useState(0);
  const [page, setPage] = useState<AdminUserPage>(EMPTY_PAGE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  const reload = useCallback(() => setReloadCount((count) => count + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    listAdminUsers(
      {
        q: filters.q || undefined,
        rol: isSuperAdmin ? filters.rol || undefined : 'CAJERO',
        estado: filters.estado || undefined,
        cafeteriaId: isSuperAdmin ? undefined : cafeteriaId || undefined,
        page: pageNumber,
        size: 20,
      },
      controller.signal,
    )
      .then((response) => {
        if (!controller.signal.aborted) setPage(response);
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setError(formatAdminUserError(caught));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [cafeteriaId, filters, isSuperAdmin, pageNumber, reloadCount]);

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPageNumber(0);
    setFilters({ ...draftFilters });
  }

  function clearFilters() {
    const cleared: Filters = { q: '', rol: '', estado: '' };
    setDraftFilters(cleared);
    setFilters(cleared);
    setPageNumber(0);
  }

  return (
    <section className="admin-users-section" aria-labelledby="admin-users-heading">
      <header className="admin-list-header">
        <div>
          <h2 id="admin-users-heading">
            {isSuperAdmin ? 'Usuarios y personal de la plataforma' : 'Cajeros de mi cafetería'}
          </h2>
          <p>
            {isSuperAdmin
              ? 'Busca cuentas, revisa su asignación y administra el acceso a la plataforma.'
              : 'Administra exclusivamente al personal de caja asignado a tu cafetería.'}
          </p>
        </div>
        <button type="button" className="admin-btn-secondary" onClick={reload} disabled={loading}>
          Actualizar listado
        </button>
      </header>

      <form className="admin-user-filters" onSubmit={submitFilters} role="search">
        <label>
          Buscar por nombre o correo
          <input
            type="search"
            value={draftFilters.q}
            onChange={(event) => setDraftFilters((current) => ({ ...current, q: event.target.value }))}
            placeholder="Ej. ana@cloudcoffee.cl"
          />
        </label>
        {isSuperAdmin ? (
          <label>
            Rol
            <select
              value={draftFilters.rol}
              onChange={(event) =>
                setDraftFilters((current) => ({
                  ...current,
                  rol: event.target.value as Filters['rol'],
                }))
              }
            >
              <option value="">Todos los roles</option>
              {Object.entries(ADMIN_USER_ROLE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Estado
          <select
            value={draftFilters.estado}
            onChange={(event) =>
              setDraftFilters((current) => ({
                ...current,
                estado: event.target.value as Filters['estado'],
              }))
            }
          >
            <option value="">Todos los estados</option>
            {Object.entries(ADMIN_USER_STATE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <div className="admin-form-actions">
          <button type="submit" className="btn-primary">Aplicar filtros</button>
          <button type="button" className="admin-btn-secondary" onClick={clearFilters}>Limpiar</button>
        </div>
      </form>

      {error ? (
        <div className="admin-feedback-error" role="alert">
          <p>{error}</p>
          <button type="button" className="admin-btn-secondary" onClick={reload}>Reintentar</button>
        </div>
      ) : null}

      {loading ? <p role="status">Cargando cuentas…</p> : null}

      {!loading && !error && page.content.length === 0 ? (
        <div className="admin-panel-notice" role="status">
          <h3>No se encontraron cuentas</h3>
          <p>Prueba con otros filtros o crea una invitación para nuevo personal.</p>
        </div>
      ) : null}

      {!error && page.content.length > 0 ? (
        <ul className="admin-users-list" aria-label="Cuentas encontradas" aria-busy={loading}>
          {page.content.map((user: AdminUser) => (
            <li key={user.usuarioId} className="admin-user-row">
              <div className="admin-user-identity">
                <strong>{user.nombre} {user.apellido}</strong>
                <span>{user.email}</span>
                <span>{ADMIN_USER_ROLE_LABELS[user.rol]}</span>
              </div>
              <div className="admin-user-metadata">
                <span className={`admin-user-status admin-user-status-${user.estado}`}>
                  {ADMIN_USER_STATE_LABELS[user.estado]}
                </span>
                <span>Cafetería: {user.cafeteriaId ?? 'Sin asignación'}</span>
                <span>Actualizada: {formatDate(user.actualizadoAt)}</span>
                {user.usuarioId === currentUserId ? <strong>Tu cuenta</strong> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {!error && page.totalPages > 1 ? (
        <nav className="admin-pagination" aria-label="Paginación de usuarios">
          <button
            type="button"
            className="admin-btn-secondary"
            disabled={page.first || loading}
            onClick={() => setPageNumber((current) => Math.max(0, current - 1))}
          >
            Anterior
          </button>
          <span>Página {page.number + 1} de {page.totalPages}</span>
          <button
            type="button"
            className="admin-btn-secondary"
            disabled={page.last || loading}
            onClick={() => setPageNumber((current) => current + 1)}
          >
            Siguiente
          </button>
        </nav>
      ) : null}
    </section>
  );
}
