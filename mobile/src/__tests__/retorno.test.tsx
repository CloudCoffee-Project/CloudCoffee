// src/__tests__/retorno.test.tsx
import { act, create } from 'react-test-renderer';

import RetornoPagoScreen from '../app/(cliente)/pago/retorno';
import { routerMock, limpiarRouter } from '../test-utils';
import { useLocalSearchParams } from 'expo-router';

jest.mock('expo-router', () => jest.requireActual('../test-utils').expoRouterMock);

const mockUseLocalSearchParams = useLocalSearchParams as jest.Mock;

describe('pantalla pago/retorno', () => {
  beforeEach(() => {
    limpiarRouter();
    mockUseLocalSearchParams.mockReset();
    mockUseLocalSearchParams.mockReturnValue({} as Record<string, string>);
  });

  it('reenvía solo compraId y pagoId a resultado-pago (estado real lo consulta backend)', async () => {
    mockUseLocalSearchParams.mockReturnValue({
      status: 'approved',
      external_reference: 'compra-ret-1',
      payment_id: 'pay-ret-1',
    } as Record<string, string>);

    await act(async () => {
      create(<RetornoPagoScreen />);
    });

    expect(routerMock.replace).toHaveBeenCalledTimes(1);
    const llamada = routerMock.replace.mock.calls[0][0];
    expect(llamada.pathname).toBe('/resultado-pago');
    expect(llamada.params.compraId).toBe('compra-ret-1');
    expect(llamada.params.pagoId).toBe('pay-ret-1');
    expect(llamada.params.estado).toBeUndefined();
  });

  it('acepta compraId/resultado del retorno backend y no reenvía el resultado visual', async () => {
    mockUseLocalSearchParams.mockReturnValue({
      compraId: 'compra-ret-2',
      resultado: 'exito',
    } as Record<string, string>);

    await act(async () => {
      create(<RetornoPagoScreen />);
    });

    const llamada = routerMock.replace.mock.calls[0][0];
    expect(llamada.pathname).toBe('/resultado-pago');
    expect(llamada.params.compraId).toBe('compra-ret-2');
    expect(llamada.params.estado).toBeUndefined();
  });

  it('usa collection_id como fallback de pagoId', async () => {
    mockUseLocalSearchParams.mockReturnValue({
      external_reference: 'compra-ret-3',
      collection_id: 'col-3',
    } as Record<string, string>);

    await act(async () => {
      create(<RetornoPagoScreen />);
    });

    const llamada = routerMock.replace.mock.calls[0][0];
    expect(llamada.params.compraId).toBe('compra-ret-3');
    expect(llamada.params.pagoId).toBe('col-3');
  });

  it('redirige a resultado-pago aunque falten params', async () => {
    mockUseLocalSearchParams.mockReturnValue({} as Record<string, string>);

    await act(async () => {
      create(<RetornoPagoScreen />);
    });

    expect(routerMock.replace).toHaveBeenCalledWith({
      pathname: '/resultado-pago',
      params: {},
    });
  });
});
