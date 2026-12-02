import { ApiRequestError } from '../services/httpClient';

export const PHONE_REGEX = /^[0-9+ ()-]{6,20}$/;
export const PHONE_FORMAT_MESSAGE =
  'Usa entre 6 y 20 caracteres: números, +, espacios, paréntesis o guiones.';
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Extrae errores por campo desde un {@link ApiRequestError} según el mapa de campos
 * devuelto por el backend hacia los nombres usados en el formulario.
 */
export function extractFieldErrors<TField extends string>(
  error: unknown,
  fieldMap: Record<string, TField>,
): Partial<Record<TField, string>> {
  const mapped: Partial<Record<TField, string>> = {};
  if (!(error instanceof ApiRequestError)) {
    return mapped;
  }

  for (const item of error.errors) {
    const targetField = fieldMap[item.field];
    if (targetField && !mapped[targetField]) {
      mapped[targetField] = item.message;
    }
  }

  return mapped;
}

/**
 * Reúne los mensajes de validación del servidor cuyos campos no corresponden a ningún
 * input mapeado en el formulario actual.
 */
export function collectUnmappedErrorMessages(
  error: unknown,
  mappedBackendFields: Iterable<string>,
): string[] {
  if (!(error instanceof ApiRequestError)) {
    return [];
  }

  const mappedSet = new Set(mappedBackendFields);
  const messages: string[] = [];
  for (const item of error.errors) {
    if (!mappedSet.has(item.field) && item.message.trim()) {
      messages.push(item.message);
    }
  }
  return messages;
}
