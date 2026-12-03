import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { listAdminCampuses, uploadCampusImage, type CampusAdminItem } from '../services/cafeteriaAdmin';
import { ApiRequestError } from '../services/httpClient';
import { catalogImageUrl, listImageProducts, uploadProductImage } from '../services/productImages';

type ImageItem = { id: string; nombre: string; imagenUrl?: string | null };
type ImageList = { content: ImageItem[]; totalPages: number };

interface ImageManagerProps {
  title: string;
  resource: 'Producto' | 'Campus';
  load: (page: number, signal: AbortSignal) => Promise<ImageList>;
  save: (id: string, file: File, signal: AbortSignal) => Promise<ImageItem>;
}

function campusImageItem({ campusId, nombre, imagenUrl }: CampusAdminItem): ImageItem {
  return { id: campusId, nombre, imagenUrl };
}

async function loadCampusImages(page: number, signal: AbortSignal): Promise<ImageList> {
  const data = await listAdminCampuses(undefined, signal, page);
  return { content: data.content.map(campusImageItem), totalPages: data.totalPages };
}

async function saveCampusImage(id: string, file: File, signal: AbortSignal): Promise<ImageItem> {
  return campusImageItem(await uploadCampusImage(id, file, signal));
}

export function ProductImageManager() {
  return <ImageManager title="Imágenes de productos" resource="Producto" load={listImageProducts} save={uploadProductImage} />;
}

export function CampusImageManager() {
  return <ImageManager title="Fotos de campus" resource="Campus" load={loadCampusImages} save={saveCampusImage} />;
}

function ImageManager({ title, resource, load, save }: ImageManagerProps) {
  const titleId = useId();
  const [page, setPage] = useState(0);
  const [data, setData] = useState<ImageList | null>(null);
  const [selected, setSelected] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const upload = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const plural = resource === 'Campus' ? 'campus' : 'productos';

  useEffect(() => () => upload.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setMessage('');
    setData(null);
    setSelected('');
    setFile(null);
    void load(page, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setData(value);
      setSelected(value.content[0]?.id ?? '');
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setError(cause instanceof ApiRequestError ? cause.detail : `No se pudieron cargar los ${plural}.`);
      }
    });
    return () => controller.abort();
  }, [load, page, plural, retry]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (upload.current || !file || !selected) return;
    setError('');
    setMessage('');
    if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5 * 1024 * 1024 || file.size === 0) {
      setError('Selecciona una imagen JPEG o PNG de hasta 5 MB.');
      return;
    }

    const controller = new AbortController();
    upload.current = controller;
    setBusy(true);
    try {
      const updated = await save(selected, file, controller.signal);
      if (controller.signal.aborted) return;
      setData(old => old && { ...old, content: old.content.map(item => item.id === updated.id ? updated : item) });
      setMessage('Imagen guardada correctamente.');
      setFile(null);
      if (input.current) input.current.value = '';
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof ApiRequestError ? cause.detail : 'No se pudo guardar la imagen. Inténtalo nuevamente.');
      }
    } finally {
      upload.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const current = data?.content.find(item => item.id === selected);
  const currentUrl = catalogImageUrl(current?.imagenUrl);
  return (
    <section className="image-manager" aria-labelledby={titleId}>
      <h2 id={titleId}>{title}</h2>
      <p>{resource === 'Campus' ? 'La foto se muestra al seleccionar o cambiar de campus. ' : ''}JPEG o PNG, hasta 5 MB.</p>
      {error && <p role="alert">{error}</p>}
      {!data ? (
        error ? <button className="btn-primary" type="button" onClick={() => setRetry(value => value + 1)}>Reintentar imágenes</button>
          : <p role="status">Cargando {plural}…</p>
      ) : (
        <>
          {data.content.length === 0 ? <p>No hay {plural} en esta página.</p> : (
            <form onSubmit={event => void submit(event)}>
              <label>
                {resource}
                <select aria-label={`${resource} para imagen`} value={selected} disabled={busy} onChange={event => {
                  setSelected(event.target.value);
                  setFile(null);
                  setError('');
                  setMessage('');
                  if (input.current) input.current.value = '';
                }}>
                  {data.content.map(item => <option key={item.id} value={item.id}>{item.nombre}</option>)}
                </select>
              </label>
              {currentUrl && <img className="image-manager-preview" src={currentUrl} alt={`Imagen actual de ${current?.nombre}`} />}
              <label>
                Fotografía
                <input ref={input} type="file" accept="image/jpeg,image/png" disabled={busy} onChange={event => {
                  setFile(event.target.files?.[0] ?? null);
                  setError('');
                  setMessage('');
                }} />
              </label>
              <button className="btn-primary" type="submit" disabled={busy || !file || !selected}>
                {busy ? 'Guardando imagen…' : 'Guardar imagen'}
              </button>
            </form>
          )}
          {data.totalPages > 1 && (
            <nav aria-label={`Páginas de ${plural} para imágenes`}>
              <button type="button" disabled={page === 0 || busy} onClick={() => setPage(value => value - 1)}>Anterior</button>
              <button type="button" disabled={page + 1 >= data.totalPages || busy} onClick={() => setPage(value => value + 1)}>Siguiente</button>
            </nav>
          )}
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
