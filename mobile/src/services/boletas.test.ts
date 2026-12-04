// src/services/boletas.test.ts
import { File } from 'expo-file-system';

import { httpClient } from './httpClient';
import { ORDENES_ENDPOINT } from './ordenes';
import { descargarBoleta, guardarBoletaEnDispositivo, guardarBoletaPdf } from './boletas';

jest.mock('expo-file-system', () => {
  const mockArchivosCreados: any[] = [];
  const MockFileCtor: any = jest.fn((...segmentos: (string | { uri: string })[]) => {
    const partes = segmentos.map((s) => (typeof s === 'string' ? s : s.uri));
    const obj: any = {
      exists: false,
      uri: partes.join('/'),
      escrito: null,
      borrado: false,
      get name() {
        const p = this.uri.split('/');
        return p[p.length - 1] ?? '';
      },
      create() {
        this.exists = true;
      },
      delete() {
        this.exists = false;
        this.borrado = true;
      },
      write(c: Uint8Array) {
        this.escrito = c;
      },
    };
    Object.setPrototypeOf(obj, MockFileCtor.prototype);
    mockArchivosCreados.push(obj);
    return obj;
  });
  return {
    File: MockFileCtor,
    Directory: { pickDirectoryAsync: jest.fn() },
    Paths: { document: { uri: 'file:///documentos' }, cache: { uri: 'file:///cache' } },
    __mockArchivosCreados: mockArchivosCreados,
  };
});

const { Directory, __mockArchivosCreados } = jest.requireMock('expo-file-system') as any;
const mockArchivosCreados: any[] = __mockArchivosCreados;
const mockPickDirectoryAsync = Directory.pickDirectoryAsync as jest.Mock;

class mockArchivoFalso {
  exists = false;
  uri: string;
  escrito: Uint8Array | null = null;
  borrado = false;

  constructor(...segmentos: (string | { uri: string })[]) {
    const partes = segmentos.map((s) => (typeof s === 'string' ? s : s.uri));
    this.uri = partes.join('/');
    mockArchivosCreados.push(this);
  }

  get name(): string {
    const partes = this.uri.split('/');
    return partes[partes.length - 1] ?? '';
  }

  create(): void {
    this.exists = true;
  }

  delete(): void {
    this.exists = false;
    this.borrado = true;
  }

  write(contenido: Uint8Array): void {
    this.escrito = contenido;
  }
}

const bytesDePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // "%PDF"

describe('descargarBoleta', () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('llama a GET /v1/orders/{id}/boleta en modo binario y devuelve los bytes', async () => {
    const getSpy = jest.spyOn(httpClient, 'get').mockResolvedValue({
      data: bytesDePdf.buffer as ArrayBuffer,
    } as never);

    const resultado = await descargarBoleta('orden-1');

    expect(getSpy).toHaveBeenCalledWith(`${ORDENES_ENDPOINT}/orden-1/boleta`, {
      responseType: 'arraybuffer',
    });
    expect(resultado).toEqual(bytesDePdf);
  });

  it('normaliza el problem+json binario de un error del gateway (RFC 9457)', async () => {
    const problemJson = JSON.stringify({ detail: 'La orden aún no está pagada' });
    const getSpy = jest.spyOn(httpClient, 'get').mockRejectedValue({
      response: {
        status: 409,
        data: new TextEncoder().encode(problemJson).buffer as ArrayBuffer,
      },
    } as never);

    await expect(descargarBoleta('orden-1')).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      message: 'La orden aún no está pagada',
    });
    expect(getSpy).toHaveBeenCalled();
  });

  it('mantiene el texto del body si el error no trae un problem+json válido', async () => {
    const getSpy = jest.spyOn(httpClient, 'get').mockRejectedValue({
      response: { status: 502, data: new TextEncoder().encode('<html>ups</html>').buffer },
    } as never);

    await expect(descargarBoleta('orden-1')).rejects.toMatchObject({
      name: 'ApiError',
      status: 502,
      message: '<html>ups</html>',
    });
    expect(getSpy).toHaveBeenCalled();
  });

  it('delega en toApiError sin respuesta HTTP (red caída)', async () => {
    const getSpy = jest.spyOn(httpClient, 'get').mockRejectedValue({
      message: 'Network Error',
      response: undefined,
    } as never);

    await expect(descargarBoleta('orden-1')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Network Error',
    });
    expect(getSpy).toHaveBeenCalled();
  });
});

describe('guardarBoletaPdf', () => {
  beforeEach(() => {
    mockArchivosCreados.length = 0;
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('escribe el PDF en documentos con nombre boleta-<orden>.pdf', () => {
    const uri = guardarBoletaPdf('orden-1', bytesDePdf);

    expect(uri).toBe('file:///documentos/boleta-orden-1.pdf');
    expect(mockArchivosCreados).toHaveLength(1);
    const archivo = mockArchivosCreados[0];
    expect(archivo.exists).toBe(true);
    expect(archivo.escrito).toEqual(bytesDePdf);
  });

  it('reemplaza una boleta previa de la misma orden en vez de acumular copias', () => {
    const archivoPrevio = new mockArchivoFalso('file:///documentos', 'boleta-orden-1.pdf');
    archivoPrevio.create();
    mockArchivosCreados.pop();
    (File as unknown as jest.Mock).mockImplementationOnce(() => archivoPrevio);

    guardarBoletaPdf('orden-1', bytesDePdf);

    expect(archivoPrevio.borrado).toBe(true);
    expect(archivoPrevio.exists).toBe(true);
    expect(archivoPrevio.escrito).toEqual(bytesDePdf);
  });
});

describe('guardarBoletaEnDispositivo', () => {
  beforeEach(() => {
    mockArchivosCreados.length = 0;
    mockPickDirectoryAsync.mockReset();
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('guarda el PDF en la carpeta elegida por el usuario usando el folio (SAF createFile)', async () => {
    const directorioMock = {
      uri: 'content://descargas',
      list: jest.fn(() => []),
      createFile: jest.fn((name: string, _mime: string | null) => {
        const archivo = new mockArchivoFalso('content://descargas', name);
        archivo.exists = true;
        return archivo;
      }),
    };
    mockPickDirectoryAsync.mockResolvedValue(directorioMock);

    const resultado = await guardarBoletaEnDispositivo('orden-1', bytesDePdf, 'CC-9801');

    expect(mockPickDirectoryAsync).toHaveBeenCalled();
    expect(directorioMock.createFile).toHaveBeenCalledWith('boleta-CC-9801.pdf', 'application/pdf');
    expect(resultado).toEqual({
      estado: 'guardada',
      uri: 'content://descargas/boleta-CC-9801.pdf',
    });
    const archivo = mockArchivosCreados[mockArchivosCreados.length - 1];
    expect(archivo.escrito).toEqual(bytesDePdf);
  });

  it('devuelve cancelada si el usuario cierra el selector', async () => {
    mockPickDirectoryAsync.mockRejectedValue(new Error('Picker cancelled'));

    await expect(guardarBoletaEnDispositivo('orden-1', bytesDePdf)).resolves.toEqual({
      estado: 'cancelada',
    });
  });
});
