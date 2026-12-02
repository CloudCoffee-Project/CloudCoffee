import { useEffect, useState } from 'react';
import { env } from '../config/env';
import { getProductById } from '../services/catalog';

// Existing carts and historical order snapshots may predate product images.
export function ProductImage({ productId, src, name, className = '' }: {
  productId?: string; src?: string | null; name: string; className?: string;
}) {
  const [resolved, setResolved] = useState<{ id?: string; src: string | null }>();
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (src || !productId) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => getProductById(productId, controller.signal)).then(product => {
      if (!controller.signal.aborted) setResolved({ id: productId, src: product.imagenUrl });
    }).catch(() => {});
    return () => controller.abort();
  }, [productId, src]);
  const value = src || (resolved?.id === productId ? resolved?.src : null);
  const url = value?.startsWith('/v1/catalog/imagenes/') && env.apiBaseUrl
    ? new URL(value, env.apiBaseUrl).href : value;
  return url && failed !== url
    ? <img className={`product-thumbnail ${className}`} src={url} alt={name} loading="lazy" onError={() => setFailed(url)} />
    : <span className={`product-thumbnail product-thumbnail-empty ${className}`} role="img" aria-label={`Sin foto de ${name}`}>
      <svg aria-hidden="true" viewBox="0 0 64 64">
        <path d="M13 22h34v17a12 12 0 0 1-12 12H25a12 12 0 0 1-12-12V22Z" />
        <path d="M47 27h4a8 8 0 0 1 0 16h-6" />
        <path d="M22 15c0-3 3-3 3-6M32 15c0-3 3-3 3-6M42 15c0-3 3-3 3-6M10 56h42" />
      </svg>
    </span>;
}
