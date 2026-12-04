// src/services/boletas.ts
//
// Boleta simplificada en PDF de una orden (INT4-48): el cliente descarga la
// boleta de una orden pagada desde el detalle de la orden. Según el doc del
// equipo se emite una boleta por orden (cada cafetería es un comercio distinto),
// con folio correlativo interno, detalle de ítems, montos y fecha.
//
// Contrato (doc del equipo, app móvil, JWT de cliente):
//   - GET /orders/{id}/boleta → descarga el PDF de la boleta simplificada de
//     una orden pagada.
//
// En mobile la ruta vive bajo el prefijo de órdenes del gateway:
//   - GET /v1/orders/{id}/boleta  (responseType arraybuffer → PDF binario)
//
// Flujo:
//   1. descargarBoleta()            → trae los bytes del PDF (httpClient inyecta
//                                     el JWT del cliente via interceptor).
//   2. guardarBoletaEnDispositivo() → pide una carpeta al usuario y guarda el PDF
//                                     directamente en el dispositivo (SAF/Files).

import { Directory, File, Paths } from 'expo-file-system';
import type { AxiosError } from 'axios';

import { ApiError, httpClient, toApiError } from './httpClient';
import type { ApiProblem } from './httpClient';
import { ORDENES_ENDPOINT } from './ordenes';

export type ResultadoGuardadoBoleta = { estado: 'guardada'; uri: string } | { estado: 'cancelada' };

/** Trae los bytes del PDF de la boleta de una orden pagada. */
export async function descargarBoleta(ordenId: string): Promise<Uint8Array> {
  try {
    const response = await httpClient.get<ArrayBuffer>(`${ORDENES_ENDPOINT}/${ordenId}/boleta`, {
      responseType: 'arraybuffer',
    });

    return new Uint8Array(response.data);
  } catch (error) {
    throw normalizarErrorDescarga(error as AxiosError<ApiProblem>);
  }
}

// Con responseType arraybuffer el problem+json de un error también llega como
// bytes; decodificarlo aquí evita mostrar el mensaje genérico de axios y
// conserva el detail del RFC 9457 como en el resto de los servicios.
function normalizarErrorDescarga(error: AxiosError<ApiProblem>): ApiError {
  const datos = error.response?.data;
  if (datos instanceof ArrayBuffer) {
    const texto = new TextDecoder().decode(new Uint8Array(datos));
    try {
      const problem = JSON.parse(texto) as ApiProblem;
      return new ApiError(problem.detail ?? error.message, error.response?.status ?? 0, problem);
    } catch {
      return new ApiError(texto || error.message, error.response?.status ?? 0);
    }
  }

  return toApiError(error);
}

function nombreBoleta(ordenId: string): string {
  return `boleta-${ordenId}.pdf`;
}

function esCancelacionPicker(error: unknown): boolean {
  return error instanceof Error && /cancel/i.test(error.name + error.message);
}

/**
 * Guarda la boleta directamente en el dispositivo. Abre el selector de carpeta
 * del sistema para que el usuario elija dónde descargarla; si cancela, se
 * devuelve `cancelada` sin tratarlo como error.
 */
export async function guardarBoletaEnDispositivo(
  ordenId: string,
  bytes: Uint8Array,
  folio?: string
): Promise<ResultadoGuardadoBoleta> {
  let directorio: Directory;
  try {
    directorio = await Directory.pickDirectoryAsync();
  } catch (error) {
    if (esCancelacionPicker(error)) {
      return { estado: 'cancelada' };
    }
    throw error;
  }

  const nombre = nombreBoleta(folio ?? ordenId);
  // En SAF (content://) no se puede usar new File()+create(); el nativo lanza:
  // "File.create function does not work with SAF content:// uris, use
  // `Directory.createFile` instead". Se usa createFile y se elimina copia
  // previa para evitar duplicados ("boleta (1).pdf").
  try {
    for (const entrada of directorio.list()) {
      if (entrada instanceof File && entrada.name === nombre) {
        entrada.delete();
      }
    }
  } catch {
    // Si el listado falla, igual intentamos crear el archivo.
  }

  const archivo = directorio.createFile(nombre, 'application/pdf');
  archivo.write(bytes);
  return { estado: 'guardada', uri: archivo.uri };
}

// Compatibilidad para pruebas/código que aún importe la escritura local.
export function guardarBoletaPdf(ordenId: string, bytes: Uint8Array, folio?: string): string {
  const archivo = new File(Paths.document, nombreBoleta(folio ?? ordenId));
  if (archivo.exists) {
    archivo.delete();
  }
  archivo.create();
  archivo.write(bytes);
  return archivo.uri;
}
