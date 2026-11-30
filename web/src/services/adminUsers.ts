import { ApiRequestError, request } from './httpClient';

export type AdminUserRole = 'CLIENTE' | 'CAJERO' | 'ADMIN_CAFETERIA' | 'SUPER_ADMIN';
export type AdminUserState = 'pendiente_activacion' | 'activa' | 'inactiva';

export interface AdminUser {
  usuarioId: string;
  email: string;
  nombre: string;
  apellido: string;
  telefono: string | null;
  rol: AdminUserRole;
  cafeteriaId: string | null;
  estado: AdminUserState;
  creadoAt: string;
  actualizadoAt: string;
  version: number;
}

export interface AdminUserPage {
  content: AdminUser[];
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
  first: boolean;
  last: boolean;
  empty: boolean;
}

export interface AdminUserFilters {
  q?: string;
  rol?: AdminUserRole;
  estado?: AdminUserState;
  cafeteriaId?: string;
  page?: number;
  size?: number;
}

export interface CreatePersonnelInput {
  email: string;
  nombre: string;
  apellido: string;
  telefono?: string;
  rol: 'CAJERO' | 'ADMIN_CAFETERIA';
  cafeteriaId: string;
}

export interface UpdateAdminUserInput {
  nombre: string;
  apellido: string;
  telefono?: string;
  version: number;
}

export const ADMIN_USER_ROLE_LABELS: Record<AdminUserRole, string> = {
  CLIENTE: 'Cliente',
  CAJERO: 'Cajero',
  ADMIN_CAFETERIA: 'Administrador de cafetería',
  SUPER_ADMIN: 'Superadministrador',
};

export const ADMIN_USER_STATE_LABELS: Record<AdminUserState, string> = {
  pendiente_activacion: 'Invitación pendiente',
  activa: 'Activa',
  inactiva: 'Inactiva',
};

export function createPersonnelIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

export function formatAdminUserError(error: unknown): string {
  if (!(error instanceof ApiRequestError)) {
    return 'No fue posible completar la operación. Revisa tu conexión e inténtalo nuevamente.';
  }

  switch (error.code) {
    case 'EMAIL_YA_REGISTRADO':
      return 'Ya existe una cuenta registrada con ese correo electrónico.';
    case 'VERSION_CONFLICTO':
      return 'La cuenta cambió en el servidor. Actualizamos el listado para que revises los datos antes de reintentar.';
    case 'ASIGNACION_NO_AUTORIZADA':
    case 'ROL_NO_PERMITIDO':
      return 'No tienes autorización para gestionar esa cuenta o cafetería.';
    case 'OPERACION_SOBRE_SI_MISMO':
      return 'No puedes desactivar ni dar de baja tu propia cuenta.';
    case 'ULTIMO_SUPER_ADMIN':
      return 'No se puede desactivar al último superadministrador activo de la plataforma.';
    case 'CAFETERIA_DADA_DE_BAJA':
      return 'La cafetería seleccionada está dada de baja y no puede recibir personal.';
    case 'CAFETERIA_NO_ENCONTRADA':
      return 'La cafetería seleccionada ya no existe o no está disponible.';
    case 'IDEMPOTENCY_CONFLICT':
      return 'La misma solicitud ya fue usada con datos diferentes. Vuelve a intentarlo.';
    case 'ESTADO_INVALIDO':
      return 'La cuenta no se encuentra en un estado compatible con esta acción.';
    case 'OPERACION_PENDIENTE':
      return 'La operación aún está procesándose. Tus datos se conservaron para que puedas reintentar.';
    default:
      if (error.errors.length > 0) {
        return error.errors.map((item) => item.message).join(' ');
      }
      return error.detail || 'Ocurrió un error al procesar la solicitud.';
  }
}

export function listAdminUsers(
  filters: AdminUserFilters = {},
  signal?: AbortSignal,
): Promise<AdminUserPage> {
  const params = new URLSearchParams({
    page: String(filters.page ?? 0),
    size: String(filters.size ?? 20),
  });
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  if (filters.rol) params.set('rol', filters.rol);
  if (filters.estado) params.set('estado', filters.estado);
  if (filters.cafeteriaId?.trim()) params.set('cafeteriaId', filters.cafeteriaId.trim());

  return request<AdminUserPage>(`/v1/auth/admin/usuarios?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export function createPersonnel(
  input: CreatePersonnelInput,
  idempotencyKey: string,
): Promise<AdminUser> {
  return request<AdminUser>('/v1/auth/admin/personal', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      email: input.email.trim(),
      nombre: input.nombre.trim(),
      apellido: input.apellido.trim(),
      telefono: input.telefono?.trim() || null,
      rol: input.rol,
      cafeteriaId: input.cafeteriaId.trim(),
    }),
  });
}

export function updateAdminUser(
  usuarioId: string,
  input: UpdateAdminUserInput,
): Promise<AdminUser> {
  return request<AdminUser>(`/v1/auth/admin/usuarios/${encodeURIComponent(usuarioId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nombre: input.nombre.trim(),
      apellido: input.apellido.trim(),
      telefono: input.telefono?.trim() || null,
      version: input.version,
    }),
  });
}

export function changeAdminUserAssignment(
  usuarioId: string,
  cafeteriaId: string,
  version: number,
): Promise<AdminUser> {
  return request<AdminUser>(
    `/v1/auth/admin/usuarios/${encodeURIComponent(usuarioId)}/asignacion`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cafeteriaId: cafeteriaId.trim(), version }),
    },
  );
}

function postUserAction(usuarioId: string, action: string): Promise<AdminUser> {
  return request<AdminUser>(
    `/v1/auth/admin/usuarios/${encodeURIComponent(usuarioId)}/${action}`,
    { method: 'POST' },
  );
}

export function resendAdminUserInvitation(usuarioId: string): Promise<AdminUser> {
  return postUserAction(usuarioId, 'invitacion');
}

export function deactivateAdminUser(usuarioId: string): Promise<AdminUser> {
  return postUserAction(usuarioId, 'desactivar');
}

export function reactivateAdminUser(usuarioId: string): Promise<AdminUser> {
  return postUserAction(usuarioId, 'reactivar');
}

export function deleteAdminUser(usuarioId: string): Promise<AdminUser> {
  return postUserAction(usuarioId, 'baja');
}
