import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  ADMIN_USER_ROLE_LABELS,
  ADMIN_USER_STATE_LABELS,
  type AdminUser,
  type AdminUserPage,
  type AdminUserRole,
  type AdminUserState,
  changeAdminUserAssignment,
  createPersonnel,
  createPersonnelIdempotencyKey,
  deactivateAdminUser,
  deleteAdminUser,
  formatAdminUserError,
  listAdminUsers,
  reactivateAdminUser,
  resendAdminUserInvitation,
  updateAdminUser,
} from '../../services/adminUsers';
import { type CafeteriaAdminItem, listAdminCafeterias } from '../../services/cafeteriaAdmin';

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

interface PersonnelDraft {
  email: string;
  nombre: string;
  apellido: string;
  telefono: string;
  rol: 'CAJERO' | 'ADMIN_CAFETERIA';
  cafeteriaId: string;
}

interface EditDraft {
  nombre: string;
  apellido: string;
  telefono: string;
}

type FieldErrors = Partial<Record<keyof PersonnelDraft | keyof EditDraft, string>>;
type DestructiveAction = 'deactivate' | 'delete';

const EMPTY_PERSONNEL_DRAFT: PersonnelDraft = {
  email: '',
  nombre: '',
  apellido: '',
  telefono: '',
  rol: 'CAJERO',
  cafeteriaId: '',
};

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

function validateName(value: string, label: string): string | null {
  if (!value.trim()) return `${label} es obligatorio.`;
  if (value.trim().length > 100) return `${label} no puede superar los 100 caracteres.`;
  return null;
}

function validatePersonnel(draft: PersonnelDraft): FieldErrors {
  const errors: FieldErrors = {};
  if (!draft.email.trim()) errors.email = 'El correo es obligatorio.';
  else if (!/^\S+@\S+\.\S+$/.test(draft.email.trim())) errors.email = 'Ingresa un correo válido.';
  const nombreError = validateName(draft.nombre, 'El nombre');
  const apellidoError = validateName(draft.apellido, 'El apellido');
  if (nombreError) errors.nombre = nombreError;
  if (apellidoError) errors.apellido = apellidoError;
  if (draft.telefono.trim() && !/^\+?[0-9 ()-]{7,20}$/.test(draft.telefono.trim())) {
    errors.telefono = 'Ingresa un teléfono válido.';
  }
  if (!draft.cafeteriaId.trim()) errors.cafeteriaId = 'Selecciona una cafetería.';
  return errors;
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
  const [cafeterias, setCafeterias] = useState<CafeteriaAdminItem[]>([]);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [personnelDraft, setPersonnelDraft] = useState<PersonnelDraft>({
    ...EMPTY_PERSONNEL_DRAFT,
    cafeteriaId: cafeteriaId ?? '',
  });
  const [idempotencyKey, setIdempotencyKey] = useState(createPersonnelIdempotencyKey);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [editingUser, setEditingUser] = useState<AdminUser | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>({ nombre: '', apellido: '', telefono: '' });
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    kind: DestructiveAction;
    user: AdminUser;
  } | null>(null);
  const [assigningUser, setAssigningUser] = useState<AdminUser | null>(null);
  const [assignmentCafeteriaId, setAssignmentCafeteriaId] = useState('');
  const feedbackRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(() => setReloadCount((count) => count + 1), []);

  useEffect(() => {
    if (!isSuperAdmin) {
      setPersonnelDraft((current) => ({ ...current, rol: 'CAJERO', cafeteriaId: cafeteriaId ?? '' }));
      return;
    }
    const controller = new AbortController();
    listAdminCafeterias({ activo: true, page: 0, size: 100 }, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setCafeterias(response.content);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCafeterias([]);
      });
    return () => controller.abort();
  }, [cafeteriaId, isSuperAdmin]);

  useEffect(() => {
    if (feedback?.type === 'error') feedbackRef.current?.focus();
  }, [feedback]);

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

  async function submitPersonnel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors = validatePersonnel(personnelDraft);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setFeedback({ type: 'error', message: 'Revisa los campos marcados antes de enviar.' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      await createPersonnel(personnelDraft, idempotencyKey);
      setFeedback({
        type: 'success',
        message: 'Invitación creada. La persona recibirá un enlace para activar su cuenta y definir su contraseña.',
      });
      setPersonnelDraft({ ...EMPTY_PERSONNEL_DRAFT, cafeteriaId: cafeteriaId ?? '' });
      setIdempotencyKey(createPersonnelIdempotencyKey());
      setFieldErrors({});
      setShowCreateForm(false);
      reload();
    } catch (caught: unknown) {
      setFeedback({ type: 'error', message: formatAdminUserError(caught) });
    } finally {
      setSubmitting(false);
    }
  }

  function beginEdit(user: AdminUser) {
    setEditingUser(user);
    setEditDraft({ nombre: user.nombre, apellido: user.apellido, telefono: user.telefono ?? '' });
    setFieldErrors({});
    setFeedback(null);
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingUser) return;
    const errors: FieldErrors = {};
    const nombreError = validateName(editDraft.nombre, 'El nombre');
    const apellidoError = validateName(editDraft.apellido, 'El apellido');
    if (nombreError) errors.nombre = nombreError;
    if (apellidoError) errors.apellido = apellidoError;
    if (editDraft.telefono.trim() && !/^\+?[0-9 ()-]{7,20}$/.test(editDraft.telefono.trim())) {
      errors.telefono = 'Ingresa un teléfono válido.';
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      await updateAdminUser(editingUser.usuarioId, { ...editDraft, version: editingUser.version });
      setFeedback({ type: 'success', message: 'Los datos de la cuenta fueron actualizados.' });
      setEditingUser(null);
      reload();
    } catch (caught: unknown) {
      setFeedback({ type: 'error', message: formatAdminUserError(caught) });
      reload();
    } finally {
      setSubmitting(false);
    }
  }

  async function runImmediateAction(user: AdminUser, action: 'invite' | 'reactivate') {
    setSubmitting(true);
    setFeedback(null);
    try {
      if (action === 'invite') await resendAdminUserInvitation(user.usuarioId);
      else await reactivateAdminUser(user.usuarioId);
      setFeedback({
        type: 'success',
        message:
          action === 'invite'
            ? `Se envió una nueva invitación a ${user.email}. La invitación anterior dejó de ser válida.`
            : `La cuenta de ${user.nombre} fue reactivada. Ya puede volver a iniciar sesión.`,
      });
      reload();
    } catch (caught: unknown) {
      setFeedback({ type: 'error', message: formatAdminUserError(caught) });
      reload();
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmDestructiveAction() {
    if (!pendingAction) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      if (pendingAction.kind === 'deactivate') {
        await deactivateAdminUser(pendingAction.user.usuarioId);
      } else {
        await deleteAdminUser(pendingAction.user.usuarioId);
      }
      setFeedback({
        type: 'success',
        message:
          pendingAction.kind === 'deactivate'
            ? `La cuenta de ${pendingAction.user.nombre} fue desactivada y sus sesiones fueron revocadas.`
            : `La cuenta de ${pendingAction.user.nombre} fue dada de baja de forma irreversible.`,
      });
      setPendingAction(null);
      reload();
    } catch (caught: unknown) {
      setFeedback({ type: 'error', message: formatAdminUserError(caught) });
      reload();
    } finally {
      setSubmitting(false);
    }
  }

  function beginAssignment(user: AdminUser) {
    setAssigningUser(user);
    setAssignmentCafeteriaId(user.cafeteriaId ?? '');
    setFeedback(null);
  }

  async function submitAssignment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assigningUser || !assignmentCafeteriaId) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await changeAdminUserAssignment(
        assigningUser.usuarioId,
        assignmentCafeteriaId,
        assigningUser.version,
      );
      setFeedback({
        type: 'success',
        message: `Se actualizó la cafetería de ${assigningUser.nombre}. Sus sesiones anteriores fueron revocadas para aplicar el nuevo alcance.`,
      });
      setAssigningUser(null);
      reload();
    } catch (caught: unknown) {
      setFeedback({ type: 'error', message: formatAdminUserError(caught) });
      reload();
    } finally {
      setSubmitting(false);
    }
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
        <div className="admin-form-actions">
          <button type="button" className="btn-primary" onClick={() => setShowCreateForm((open) => !open)}>
            {showCreateForm ? 'Cerrar invitación' : 'Invitar personal'}
          </button>
          <button type="button" className="admin-btn-secondary" onClick={reload} disabled={loading}>
            Actualizar listado
          </button>
        </div>
      </header>

      {feedback ? (
        <div
          ref={feedbackRef}
          className={feedback.type === 'success' ? 'admin-feedback-success' : 'admin-feedback-error'}
          role={feedback.type === 'error' ? 'alert' : 'status'}
          tabIndex={feedback.type === 'error' ? -1 : undefined}
        >
          {feedback.message}
        </div>
      ) : null}

      {showCreateForm ? (
        <form className="admin-panel-card" onSubmit={submitPersonnel} noValidate>
          <div>
            <h3>Invitar nuevo personal</h3>
            <p>No se asigna una contraseña permanente: la persona la definirá al activar su invitación.</p>
          </div>
          <div className="admin-form-grid">
            <label>
              Correo electrónico
              <input
                type="email"
                autoComplete="email"
                value={personnelDraft.email}
                aria-invalid={Boolean(fieldErrors.email)}
                onChange={(event) => setPersonnelDraft((current) => ({ ...current, email: event.target.value }))}
              />
              {fieldErrors.email ? <span className="admin-field-error">{fieldErrors.email}</span> : null}
            </label>
            <label>
              Nombre
              <input
                value={personnelDraft.nombre}
                autoComplete="given-name"
                aria-invalid={Boolean(fieldErrors.nombre)}
                onChange={(event) => setPersonnelDraft((current) => ({ ...current, nombre: event.target.value }))}
              />
              {fieldErrors.nombre ? <span className="admin-field-error">{fieldErrors.nombre}</span> : null}
            </label>
            <label>
              Apellido
              <input
                value={personnelDraft.apellido}
                autoComplete="family-name"
                aria-invalid={Boolean(fieldErrors.apellido)}
                onChange={(event) => setPersonnelDraft((current) => ({ ...current, apellido: event.target.value }))}
              />
              {fieldErrors.apellido ? <span className="admin-field-error">{fieldErrors.apellido}</span> : null}
            </label>
            <label>
              Teléfono (opcional)
              <input
                type="tel"
                value={personnelDraft.telefono}
                autoComplete="tel"
                aria-invalid={Boolean(fieldErrors.telefono)}
                onChange={(event) => setPersonnelDraft((current) => ({ ...current, telefono: event.target.value }))}
              />
              {fieldErrors.telefono ? <span className="admin-field-error">{fieldErrors.telefono}</span> : null}
            </label>
            {isSuperAdmin ? (
              <label>
                Rol
                <select
                  value={personnelDraft.rol}
                  onChange={(event) => setPersonnelDraft((current) => ({
                    ...current,
                    rol: event.target.value as PersonnelDraft['rol'],
                  }))}
                >
                  <option value="CAJERO">Cajero</option>
                  <option value="ADMIN_CAFETERIA">Administrador de cafetería</option>
                </select>
              </label>
            ) : null}
            <label>
              Cafetería
              {isSuperAdmin ? (
                <select
                  value={personnelDraft.cafeteriaId}
                  aria-invalid={Boolean(fieldErrors.cafeteriaId)}
                  onChange={(event) => setPersonnelDraft((current) => ({ ...current, cafeteriaId: event.target.value }))}
                >
                  <option value="">Selecciona una cafetería</option>
                  {cafeterias.map((item) => (
                    <option key={item.cafeteriaId} value={item.cafeteriaId}>{item.nombre}</option>
                  ))}
                </select>
              ) : (
                <input value={cafeteriaId ?? ''} readOnly aria-readonly="true" />
              )}
              {fieldErrors.cafeteriaId ? <span className="admin-field-error">{fieldErrors.cafeteriaId}</span> : null}
            </label>
          </div>
          <div className="admin-form-actions">
            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting ? 'Enviando invitación…' : 'Enviar invitación'}
            </button>
            <button type="button" className="admin-btn-secondary" onClick={() => setShowCreateForm(false)} disabled={submitting}>
              Cancelar
            </button>
          </div>
        </form>
      ) : null}

      {editingUser ? (
        <form className="admin-panel-card" onSubmit={submitEdit} noValidate>
          <div>
            <h3>Editar a {editingUser.nombre} {editingUser.apellido}</h3>
            <p>El correo y el rol son datos de identidad y no se modifican desde este formulario.</p>
          </div>
          <div className="admin-form-grid">
            <label>
              Nombre
              <input value={editDraft.nombre} aria-invalid={Boolean(fieldErrors.nombre)} onChange={(event) => setEditDraft((current) => ({ ...current, nombre: event.target.value }))} />
              {fieldErrors.nombre ? <span className="admin-field-error">{fieldErrors.nombre}</span> : null}
            </label>
            <label>
              Apellido
              <input value={editDraft.apellido} aria-invalid={Boolean(fieldErrors.apellido)} onChange={(event) => setEditDraft((current) => ({ ...current, apellido: event.target.value }))} />
              {fieldErrors.apellido ? <span className="admin-field-error">{fieldErrors.apellido}</span> : null}
            </label>
            <label>
              Teléfono (opcional)
              <input type="tel" value={editDraft.telefono} aria-invalid={Boolean(fieldErrors.telefono)} onChange={(event) => setEditDraft((current) => ({ ...current, telefono: event.target.value }))} />
              {fieldErrors.telefono ? <span className="admin-field-error">{fieldErrors.telefono}</span> : null}
            </label>
          </div>
          <div className="admin-form-actions">
            <button type="submit" className="btn-primary" disabled={submitting}>{submitting ? 'Guardando…' : 'Guardar cambios'}</button>
            <button type="button" className="admin-btn-secondary" onClick={() => setEditingUser(null)} disabled={submitting}>Cancelar</button>
          </div>
        </form>
      ) : null}

      {assigningUser ? (
        <form className="admin-panel-card admin-confirm-box" onSubmit={submitAssignment}>
          <div>
            <h3>Reasignar a {assigningUser.nombre} {assigningUser.apellido}</h3>
            <p>
              La reasignación revocará sus sesiones activas. La persona deberá iniciar sesión de nuevo
              y solo tendrá acceso a la cafetería seleccionada.
            </p>
          </div>
          <label>
            Nueva cafetería
            <select value={assignmentCafeteriaId} onChange={(event) => setAssignmentCafeteriaId(event.target.value)} required>
              <option value="">Selecciona una cafetería</option>
              {cafeterias.map((item) => (
                <option key={item.cafeteriaId} value={item.cafeteriaId}>{item.nombre}</option>
              ))}
            </select>
          </label>
          <div className="admin-form-actions">
            <button type="submit" className="btn-primary" disabled={submitting || !assignmentCafeteriaId}>
              {submitting ? 'Reasignando…' : 'Confirmar reasignación'}
            </button>
            <button type="button" className="admin-btn-secondary" onClick={() => setAssigningUser(null)} disabled={submitting}>Cancelar</button>
          </div>
        </form>
      ) : null}

      {pendingAction ? (
        <section className="admin-panel-card admin-confirm-box" role="alertdialog" aria-labelledby="admin-confirm-title">
          <div>
            <h3 id="admin-confirm-title">
              {pendingAction.kind === 'deactivate' ? '¿Desactivar esta cuenta?' : '¿Dar de baja esta cuenta?'}
            </h3>
            <p>
              {pendingAction.kind === 'deactivate'
                ? `${pendingAction.user.nombre} perderá el acceso inmediatamente y todas sus sesiones activas serán revocadas. La cuenta podrá reactivarse más adelante.`
                : `Esta acción es irreversible: se revocarán las sesiones y se eliminará la asignación de ${pendingAction.user.nombre}.`}
            </p>
          </div>
          <div className="admin-form-actions">
            <button type="button" className="admin-btn-danger" onClick={confirmDestructiveAction} disabled={submitting}>
              {submitting ? 'Procesando…' : pendingAction.kind === 'deactivate' ? 'Sí, desactivar' : 'Sí, dar de baja'}
            </button>
            <button type="button" className="admin-btn-secondary" onClick={() => setPendingAction(null)} disabled={submitting}>Cancelar</button>
          </div>
        </section>
      ) : null}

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
              <div className="admin-form-actions">
                <button type="button" className="admin-btn-secondary" onClick={() => beginEdit(user)}>
                  Editar datos
                </button>
                {user.estado === 'pendiente_activacion' ? (
                  <button type="button" className="admin-btn-secondary" onClick={() => runImmediateAction(user, 'invite')} disabled={submitting}>
                    Reenviar invitación
                  </button>
                ) : null}
                {isSuperAdmin && ['CAJERO', 'ADMIN_CAFETERIA'].includes(user.rol) ? (
                  <button type="button" className="admin-btn-secondary" onClick={() => beginAssignment(user)}>
                    Cambiar cafetería
                  </button>
                ) : null}
                {user.estado === 'inactiva' ? (
                  <button type="button" className="admin-btn-secondary" onClick={() => runImmediateAction(user, 'reactivate')} disabled={submitting}>
                    Reactivar
                  </button>
                ) : user.usuarioId !== currentUserId ? (
                  <button type="button" className="admin-btn-danger" onClick={() => setPendingAction({ kind: 'deactivate', user })}>
                    Desactivar
                  </button>
                ) : null}
                {isSuperAdmin && user.usuarioId !== currentUserId ? (
                  <button type="button" className="admin-btn-danger" onClick={() => setPendingAction({ kind: 'delete', user })}>
                    Dar de baja
                  </button>
                ) : null}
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
