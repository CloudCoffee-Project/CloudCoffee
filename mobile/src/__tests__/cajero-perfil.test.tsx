// src/__tests__/cajero-perfil.test.tsx
//
// Perfil del cajero (INT4-117): la pantalla solo consulta los datos personales
// (sin edición) y permite cerrar sesión. Se cubren la carga, el error con
// reintento, el cierre de sesión y la salida explícita que agregó INT4-146.
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { TextInput } from 'react-native';

import CajeroPerfilScreen from '../app/(cajero)/perfil';
import { obtenerPerfil } from '../services/auth';
import { ApiError } from '../services/httpClient';
import { useAuth } from '../context/AuthContext';
import {
  desmontar,
  limpiarRouter,
  promesaPendiente,
  pulsar,
  pulsarPorTexto,
  routerMock,
  texto,
  textoDe,
} from '../test-utils';
import type { PerfilUsuario } from '../types/domain';

jest.mock('../services/auth', () => ({
  obtenerPerfil: jest.fn(),
}));

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

jest.mock('../context/AuthContext', () => ({
  useAuth: jest.fn(() => ({ cerrarSesion: jest.fn() })),
}));

const mockObtenerPerfil = obtenerPerfil as unknown as jest.Mock;
const mockUseAuth = useAuth as unknown as jest.Mock;

const perfilMock: PerfilUsuario = {
  id: 'uuid-cajero-1',
  email: 'cajero@uct.cl',
  nombre: 'Francisca',
  apellido: 'Ríos',
  telefono: '+56 9 5555 4444',
  rol: 'CAJERO',
  verificado: true,
};

let arbolActual: ReactTestRenderer | null = null;

async function renderizarPerfil(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<CajeroPerfilScreen />);
  });
  // Deja resolver la promesa del GET inicial dentro del act.
  await act(async () => {});
  arbolActual = tree;
  return tree;
}

beforeEach(() => {
  mockObtenerPerfil.mockReset();
  mockUseAuth.mockReset();
  mockUseAuth.mockReturnValue({ cerrarSesion: jest.fn() });
  limpiarRouter();
});

afterEach(() => {
  if (arbolActual !== null) {
    desmontar(arbolActual);
    arbolActual = null;
  }
});

describe('Perfil del cajero', () => {
  it('muestra los datos personales de solo lectura', async () => {
    mockObtenerPerfil.mockResolvedValue(perfilMock);

    const tree = await renderizarPerfil();

    const info = tree.root.findByProps({ testID: 'perfil-cajero-info' });
    expect(textoDe(info)).toContain('Francisca');
    expect(textoDe(info)).toContain('Ríos');
    expect(textoDe(info)).toContain('cajero@uct.cl');
    expect(textoDe(info)).toContain('Solo lectura');
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  }, 20000);

  it('muestra el indicador de carga mientras resuelve el perfil', async () => {
    mockObtenerPerfil.mockReturnValue(promesaPendiente<PerfilUsuario>());

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<CajeroPerfilScreen />);
    });
    arbolActual = tree;

    expect(tree.root.findByProps({ testID: 'cargando-perfil-cajero' })).toBeTruthy();
    expect(tree.root.findAllByProps({ testID: 'perfil-cajero-info' })).toHaveLength(0);
  }, 20000);

  it('muestra el error normalizado y reintenta la carga', async () => {
    mockObtenerPerfil.mockRejectedValueOnce(new ApiError('Servicio no disponible', 503));

    const tree = await renderizarPerfil();

    const error = tree.root.findByProps({ testID: 'perfil-cajero-error' });
    expect(textoDe(error)).toContain('No pudimos cargar tu perfil');
    expect(textoDe(error)).toContain('Servicio no disponible');

    mockObtenerPerfil.mockResolvedValue(perfilMock);
    await pulsar(tree, 'reintentar-perfil-cajero');

    expect(mockObtenerPerfil).toHaveBeenCalledTimes(2);
    expect(texto(tree, 'perfil-cajero-info')).toContain('cajero@uct.cl');
    expect(tree.root.findAllByProps({ testID: 'perfil-cajero-error' })).toHaveLength(0);
  }, 20000);

  it('usa un mensaje de respaldo si el error llega sin detalle', async () => {
    mockObtenerPerfil.mockRejectedValue(new ApiError('', 500));

    const tree = await renderizarPerfil();

    const error = tree.root.findByProps({ testID: 'perfil-cajero-error' });
    expect(textoDe(error)).toContain('No se pudo cargar el perfil.');
  }, 20000);

  it('vuelve a la pantalla anterior con el botón de volver', async () => {
    mockObtenerPerfil.mockResolvedValue(perfilMock);

    const tree = await renderizarPerfil();
    // El testID queda en el Pressable memo; se pulsa por su texto visible.
    await pulsarPorTexto(tree, '← Volver');

    expect(routerMock.back).toHaveBeenCalled();
  }, 20000);

  it('cierra la sesión desde el botón del footer', async () => {
    mockObtenerPerfil.mockResolvedValue(perfilMock);
    const cerrarSesion = jest.fn().mockResolvedValue(undefined);
    mockUseAuth.mockReturnValue({ cerrarSesion });

    const tree = await renderizarPerfil();
    await pulsar(tree, 'cerrar-sesion-cajero');

    expect(cerrarSesion).toHaveBeenCalledTimes(1);
  }, 20000);

  it('no deja la pantalla bloqueada si el cierre de sesión falla', async () => {
    mockObtenerPerfil.mockResolvedValue(perfilMock);
    const cerrarSesion = jest.fn().mockRejectedValue(new Error('falla de red'));
    mockUseAuth.mockReturnValue({ cerrarSesion });

    const tree = await renderizarPerfil();
    await pulsar(tree, 'cerrar-sesion-cajero');

    expect(cerrarSesion).toHaveBeenCalledTimes(1);
    // La pantalla sigue montada y el botón se puede volver a pulsar.
    expect(tree.root.findByProps({ testID: 'cerrar-sesion-cajero' })).toBeTruthy();
  }, 20000);

  it('muestra el correo del cajero aunque los apellidos vengan vacíos', async () => {
    mockObtenerPerfil.mockResolvedValue({ ...perfilMock, apellido: '' });

    const tree = await renderizarPerfil();

    expect(texto(tree, 'perfil-cajero-info')).toContain('cajero@uct.cl');
  }, 20000);
});
