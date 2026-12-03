// src/__tests__/cliente-campus.test.tsx
// Cubre la selección de campus (INT4-27): el listado sale del catálogo real
// (nunca de una lista local), la confirmación persiste la sede y entra al
// catálogo, y el error del gateway se muestra normalizado con reintento.
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import CampusScreen from '../app/(cliente)/campus';
import {
  guardarCampusSeleccionado,
  leerCampusSeleccionado,
  listarCampus,
} from '../services/catalog';
import { useFocusEffect } from 'expo-router';
import { ApiError } from '../services/httpClient';
import { limpiarRouter, promesaPendiente, routerMock, textoDe } from '../test-utils';
import type { Campus } from '../types/domain';

const mockVaciar = jest.fn();

// La pantalla solo necesita `vaciar` del carrito para limpiarlo al cambiar de
// campus; el resto del contexto no participa de esta prueba.
jest.mock('../context/CarritoContext', () => ({
  useCarrito: () => ({ vaciar: mockVaciar }),
}));

jest.mock('../services/catalog', () => ({
  guardarCampusSeleccionado: jest.fn(),
  leerCampusSeleccionado: jest.fn(),
  listarCampus: jest.fn(),
}));

// AsyncStorage no existe como módulo nativo en Jest; se mockea su superficie.
jest.mock(
  '@react-native-async-storage/async-storage',
  () => jest.requireActual('../test-utils').asyncStorageMock
);

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('../test-utils').safeAreaContextMock
);

const mockListar = listarCampus as unknown as jest.Mock;
const mockLeer = leerCampusSeleccionado as unknown as jest.Mock;
const mockGuardar = guardarCampusSeleccionado as unknown as jest.Mock;
const mockUseFocusEffect = useFocusEffect as unknown as jest.Mock;

const campusMock: Campus[] = [
  { id: 'campus-1', nombre: 'Campus San Francisco', direccion: 'Manuel Montt 056, Temuco' },
  { id: 'campus-2', nombre: 'Campus San Juan Pablo II', direccion: 'Peligde, Temuco' },
];

// Renderiza la pantalla y ejecuta el callback que el mock de useFocusEffect
// capturó (equivale a que la pantalla gane foco y cargue el campus).
// Último árbol renderizado, para desmontarlo al final de cada test.
let arbolActual: ReactTestRenderer | null = null;

async function renderCampus(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<CampusScreen />);
  });
  arbolActual = tree;

  const llamadas = mockUseFocusEffect.mock.calls;
  const callback = llamadas[llamadas.length - 1][0];
  await act(async () => {
    callback();
  });

  return tree;
}

beforeEach(() => {
  mockListar.mockReset();
  mockLeer.mockReset();
  mockGuardar.mockReset();
  mockUseFocusEffect.mockReset();
  mockVaciar.mockReset();
  limpiarRouter();
  mockListar.mockResolvedValue(campusMock);
  mockLeer.mockResolvedValue(null);
  mockGuardar.mockResolvedValue(undefined);
});

// Desmontar al terminar cada test para que ningún timer pendiente dispare un
// setState fuera de act().
afterEach(() => {
  if (arbolActual !== null) {
    act(() => arbolActual?.unmount());
    arbolActual = null;
  }
});

describe('Selección de campus', () => {
  it('carga el listado desde el catálogo real', async () => {
    const tree = await renderCampus();

    expect(mockListar).toHaveBeenCalled();
    expect(tree.root.findByProps({ testID: 'campus-card-campus-1' })).toBeTruthy();
    expect(tree.root.findByProps({ testID: 'campus-card-campus-2' })).toBeTruthy();
  });

  it('muestra el esqueleto de la lista mientras carga', async () => {
    mockListar.mockReturnValue(promesaPendiente<Campus[]>());

    const tree = await renderCampus();

    expect(tree.root.findByProps({ testID: 'campus-esqueleto' })).toBeTruthy();
    expect(() => tree.root.findByProps({ testID: 'campus-lista' })).toThrow();
  });

  it('no preselecciona ningún campus cuando no hay selección previa', async () => {
    const tree = await renderCampus();

    const primera = tree.root.findByProps({ testID: 'campus-card-campus-1' });
    const segunda = tree.root.findByProps({ testID: 'campus-card-campus-2' });
    const continuar = tree.root.findByProps({ testID: 'campus-confirmar' });

    expect(textoDe(primera)).toContain('›');
    expect(textoDe(segunda)).toContain('›');
    expect(continuar.props.disabled).toBe(true);
  });

  it('preselecciona el campus guardado si sigue en el catálogo', async () => {
    mockLeer.mockResolvedValue(campusMock[1]);

    const tree = await renderCampus();

    const primera = tree.root.findByProps({ testID: 'campus-card-campus-1' });
    const segunda = tree.root.findByProps({ testID: 'campus-card-campus-2' });

    expect(textoDe(segunda)).toContain('✓');
    expect(textoDe(primera)).toContain('›');
  });

  it('no preselecciona el primero si el guardado ya no está en el catálogo', async () => {
    mockLeer.mockResolvedValue({ id: 'campus-obsoleto', nombre: 'Sede antigua', direccion: '' });

    const tree = await renderCampus();

    const primera = tree.root.findByProps({ testID: 'campus-card-campus-1' });
    const segunda = tree.root.findByProps({ testID: 'campus-card-campus-2' });
    const continuar = tree.root.findByProps({ testID: 'campus-confirmar' });

    expect(textoDe(primera)).toContain('›');
    expect(textoDe(segunda)).toContain('›');
    expect(continuar.props.disabled).toBe(true);
  });

  it('ofrece volver al catálogo si ya había una selección previa', async () => {
    mockLeer.mockResolvedValue(campusMock[0]);

    const tree = await renderCampus();

    expect(tree.root.findByProps({ testID: 'campus-volver' })).toBeTruthy();
  });

  it('no ofrece volver al catálogo en el primer ingreso', async () => {
    const tree = await renderCampus();

    expect(() => tree.root.findByProps({ testID: 'campus-volver' })).toThrow();
  });

  it('guarda el campus elegido y entra al catálogo al confirmar', async () => {
    const tree = await renderCampus();

    await act(async () => {
      tree.root.findByProps({ testID: 'campus-card-campus-2' }).props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ testID: 'campus-confirmar' }).props.onPress();
    });

    expect(mockGuardar).toHaveBeenCalledWith(campusMock[1]);
    expect(routerMock.replace).toHaveBeenCalledWith('/(cliente)');
    // Primer ingreso (no había sede guardada): no hay carrito que vaciar.
    expect(mockVaciar).not.toHaveBeenCalled();
  });

  it('vacía el carrito al confirmar un campus distinto al guardado', async () => {
    mockLeer.mockResolvedValue(campusMock[0]);

    const tree = await renderCampus();

    await act(async () => {
      tree.root.findByProps({ testID: 'campus-card-campus-2' }).props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ testID: 'campus-confirmar' }).props.onPress();
    });

    // Mezclar ofertas de dos sedes haría fallar la cotización del backend.
    expect(mockVaciar).toHaveBeenCalledTimes(1);
  });

  it('no vacía el carrito si se confirma la misma sede guardada', async () => {
    mockLeer.mockResolvedValue(campusMock[0]);

    const tree = await renderCampus();

    await act(async () => {
      tree.root.findByProps({ testID: 'campus-card-campus-1' }).props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ testID: 'campus-confirmar' }).props.onPress();
    });

    expect(mockGuardar).toHaveBeenCalledWith(campusMock[0]);
    expect(mockVaciar).not.toHaveBeenCalled();
  });

  it('muestra el error normalizado con botón de reintentar', async () => {
    mockListar.mockRejectedValue(new ApiError('No pudimos listar los campus', 500));

    const tree = await renderCampus();

    expect(tree.root.findByProps({ testID: 'campus-error' })).toBeTruthy();
    expect(tree.root.findByProps({ testID: 'campus-reintentar' })).toBeTruthy();
  });

  it('reintenta la carga al pulsar el botón', async () => {
    mockListar.mockRejectedValue(new ApiError('No pudimos listar los campus', 500));
    const tree = await renderCampus();
    const llamadasAntes = mockListar.mock.calls.length;

    mockListar.mockResolvedValue(campusMock);
    await act(async () => {
      tree.root.findByProps({ testID: 'campus-reintentar' }).props.onPress();
    });

    expect(mockListar.mock.calls.length).toBe(llamadasAntes + 1);
    expect(tree.root.findByProps({ testID: 'campus-lista' })).toBeTruthy();
  });

  it('muestra vacío cuando el catálogo no tiene campus', async () => {
    mockListar.mockResolvedValue([]);

    const tree = await renderCampus();

    expect(tree.root.findByProps({ testID: 'campus-vacio' })).toBeTruthy();
  });

  it('muestra el error de guardado si la persistencia falla', async () => {
    mockGuardar.mockRejectedValue(new Error('almacenamiento lleno'));
    const tree = await renderCampus();

    await act(async () => {
      tree.root.findByProps({ testID: 'campus-card-campus-1' }).props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ testID: 'campus-confirmar' }).props.onPress();
    });

    expect(tree.root.findByProps({ testID: 'campus-error-guardado' })).toBeTruthy();
    expect(routerMock.replace).not.toHaveBeenCalled();
    // Si no se pudo persistir la sede, el carrito queda intacto.
    expect(mockVaciar).not.toHaveBeenCalled();
  });
});
