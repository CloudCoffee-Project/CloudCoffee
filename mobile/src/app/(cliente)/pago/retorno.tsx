// src/app/(cliente)/pago/retorno.tsx
//
// Retorno de Checkout Pro (App Link / Universal Link / deep link).
// El backend redirige a .../pago/retorno?compraId=...&resultado=...
// Esta pantalla NO confía en el resultado visual: solo reenvía compraId a
// resultado-pago, que consulta GET /v1/compras/{compraId}/pago.

import { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';

function primerValor(valor: string | string[] | undefined): string | undefined {
  if (Array.isArray(valor)) return valor[0];
  return valor;
}

export default function RetornoPagoScreen() {
  const params = useLocalSearchParams();
  const yaNavego = useRef(false);

  useEffect(() => {
    if (yaNavego.current) return;
    yaNavego.current = true;

    const compraId =
      primerValor(params.compraId as string | string[] | undefined) ??
      primerValor(params.external_reference as string | string[] | undefined) ??
      '';

    const pagoId =
      primerValor(params.pagoId as string | string[] | undefined) ??
      primerValor(params.payment_id as string | string[] | undefined) ??
      primerValor(params.collection_id as string | string[] | undefined) ??
      '';

    router.replace({
      pathname: '/resultado-pago',
      params: {
        ...(compraId ? { compraId } : {}),
        ...(pagoId ? { pagoId } : {}),
      },
    });
  }, [params]);

  return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
      <ActivityIndicator size="large" />
    </View>
  );
}
