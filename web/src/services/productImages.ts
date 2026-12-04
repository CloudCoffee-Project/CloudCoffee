import { env } from '../config/env';
export const CATALOG_IMAGE_TYPES = ['image/jpeg', 'image/png'];

export function isUploadableCatalogImage(file: File): boolean {
  return CATALOG_IMAGE_TYPES.includes(file.type) && file.size > 0 && file.size <= 5 * 1024 * 1024;
}

export function catalogImageUrl(value?: string | null): string | undefined {
  if (!value) return undefined;
  return value.startsWith('/v1/catalog/imagenes/') && env.apiBaseUrl ? new URL(value, env.apiBaseUrl).href : value;
}
export { catalogImageUrl as productImageUrl };
