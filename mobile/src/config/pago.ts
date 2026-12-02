// src/config/pago.ts
//
// Modo de pago del checkout. Por defecto la app usa Checkout Pro de Mercado
// Pago, que es el contrato de main: POST /v1/compras/{id}/pago con
// { canalRetorno: 'mobile' }.
//
// Para QA local sin credenciales de Mercado Pago se puede levantar el backend
// con ORDER_PAYMENT_PROVIDER=simulado y arrancar Expo con
// EXPO_PUBLIC_PAYMENT_MODE=simulado. En ese modo la app envía el contrato del
// pago simulado de Order ({ escenario }) y el backend decide el resultado.

export const PAGO_SIMULADO = process.env.EXPO_PUBLIC_PAYMENT_MODE === 'simulado';

// El backend simulado admite aprobar | rechazar | pendiente. En desarrollo se
// usa aprobar para poder recorrer el flujo completo hasta el retiro.
export const ESCENARIO_PAGO_SIMULADO = 'aprobar' as const;
