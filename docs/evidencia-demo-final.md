# Índice de evidencia de la demo final (INT2-70)

Este índice reúne evidencia ya ejecutada por las tareas de aceptación. No
convierte la existencia de código o pantallas en un `PASS`: cada afirmación
enlaza una corrida, prueba o verificación observable.

## 1. Snapshot de preparación

| Campo | Valor |
| --- | --- |
| Fecha de comprobación pública | `2026-12-01T16:17:41-03:00` |
| SHA base de la rama de demo | `98be0adca6b79454a78d9a3d68958b2b685b55d6` |
| Web | `https://cloudcoffee.inf.uct.cl` — HTTP `200` |
| API Gateway | `https://api-cloudcoffee.inf.uct.cl` — health `UP` |
| Datos | Fixtures y cuentas exclusivamente de prueba |

La verificación pública puede repetirse sin mutar el entorno:

```bash
./scripts/collect-demo-evidence.sh --public
```

Los resultados se escriben en `backend/target/demo-evidence/`, que no se
versiona. El archivo `metadata.md` asocia automáticamente fecha, SHA, rama y
URLs con las respuestas recolectadas.

## 2. Evidencia por criterio de aceptación

| Criterio INT2-70 | Estado | Evidencia principal |
| --- | --- | --- |
| Cuatro roles y administración | PASS registrado | [Aceptación web Sandbox](verificacion-aceptacion-web-sandbox.md#2-matriz-de-verificación-por-rol-api--navegador-web) |
| Compra multi-cafetería y Checkout Pro Sandbox | PASS registrado | [Ejecución real de Checkout Pro](verificacion-aceptacion-web-sandbox.md#3-ejecución-real-de-int2-61-contra-mercado-pago-checkout-pro-sandbox) |
| Retorno web y conciliación confirmada por Order | PASS registrado | [Cliente y retorno HTTPS](verificacion-aceptacion-web-sandbox.md#21-público-y-cliente-compradorcloudcoffeedev) |
| Preparación, QR y entrega única | PASS registrado | [Cumplimiento punta a punta](verificacion-aceptacion-web-sandbox.md#32-ejecución-final-post-despliegue-tras-pr-269-y-configuración-order_pickup_encryption_key-04360452-utc) |
| No retirados con reingreso/descarte | PASS registrado | [Aceptación del cajero](verificacion-aceptacion-web-sandbox.md#22-cajero-cajerocentralcloudcoffeedev-cajerosinasignarcloudcoffeedev-cajeropatiocloudcoffeedev) y [matriz backend](aceptacion/matriz-trazabilidad-backend.md) |
| Comprobante PDF | PASS registrado | [Aceptación web](verificacion-aceptacion-web-sandbox.md) y [aceptación backend](aceptacion/informe-aceptacion-final.md) |
| WebSocket, push backend y correo | PASS automatizado | [Matriz backend: notificaciones](aceptacion/matriz-trazabilidad-backend.md) |
| SHA, versiones, configuración y CI | PASS registrado | [Informe backend](aceptacion/informe-aceptacion-final.md#1-versión-y-entorno-evaluado) |
| Errores y límites reales | DOCUMENTADO | [Defectos web/Sandbox](verificacion-aceptacion-web-sandbox.md#4-defectos-reproducibles-encontrados-y-estado) y [registro backend](aceptacion/registro-defectos.md) |

## 3. Dos modos de pago, dos propósitos

No deben mezclarse en la exposición:

| Contexto | Configuración | Propósito |
| --- | --- | --- |
| Web desplegada de demostración | `ORDER_PAYMENT_PROVIDER=mercadopago_sandbox`, `PAYMENT_PROVIDER=mercadopago_sandbox` | Recorrido real de Checkout Pro con cuentas y tarjetas de prueba |
| Entorno local y suites deterministas | `ORDER_PAYMENT_PROVIDER=simulado`, `PAYMENT_PROVIDER=disabled` | Repetir aprobación, rechazo, pendiente, fallos y compensaciones sin proveedor externo |

En ambos casos Order conserva la autoridad sobre la compra, las órdenes y los
efectos en reservas. Los parámetros de retorno del navegador nunca autorizan el
pago por sí mismos.

## 4. Resultados registrados reutilizados

### Backend integrado

La corrida consolidada de INT2-84 registró:

- `1536` pruebas ejecutadas correctamente;
- `0` fallos y `0` errores;
- smoke de `15/15` contenedores saludables;
- E2E de compra aprobada y fallos/compensaciones;
- RabbitMQ, DLQ, Mailpit y comprobante PDF.

Detalle: [informe-aceptacion-final.md](aceptacion/informe-aceptacion-final.md).

### Web y Sandbox

La aceptación de INT2-63 registró:

- `40` archivos y `308` pruebas web aprobadas en la reejecución final;
- los cuatro roles verificados;
- tres compras Sandbox conciliadas como aprobadas en la corrida final;
- compra multi-cafetería, retorno HTTPS, entrega única y comprobante;
- aislamiento por usuario, rol y cafetería.

Detalle: [verificacion-aceptacion-web-sandbox.md](verificacion-aceptacion-web-sandbox.md).

## 5. Límites y defectos que deben declararse

1. **Webhook HMAC de Mercado Pago:** el secreto operativo debe estar
   sincronizado con Kubero. La aceptación observó rechazos por firma incorrecta;
   la conciliación periódica acreditó los pagos correctamente. No se debe afirmar
   que el webhook inmediato funciona hasta verificarlo nuevamente.
2. **Rechazo y pendiente en Checkout Pro vivo:** la sesión final del proveedor
   devolvió aprobación para las tarjetas usadas. Rechazo y pendiente están
   cubiertos por suites automatizadas, pero no deben presentarse como evidencia
   de una ejecución viva que no ocurrió.
3. **Postman DEF-001:** la corrida backend registró cuatro aserciones fallidas
   por un payload estático de tooling, mientras las pruebas del dominio de no
   retirados pasaron. Consultar
   [registro-defectos.md](aceptacion/registro-defectos.md).
4. **Push:** INT2 demuestra enrutamiento backend con tokens ficticios. No exige
   una aplicación móvil ni credenciales Firebase reales durante la demo.

## 6. Evidencia que no debe versionarse

- contraseñas de cuentas de prueba compartidas;
- JWT, refresh tokens, cookies o cabeceras `Authorization`;
- códigos QR opacos;
- access tokens, claves HMAC o credenciales de Mercado Pago;
- credenciales Firebase/SMTP;
- archivos de sesión Sandbox;
- respuestas con datos personales;
- dumps de base de datos.

Capturas, PDFs y respuestas JSON se sanitizan antes de compartirse. Los
artefactos temporales viven bajo `backend/target/` o `/tmp`.

## 7. Orden de consulta durante la defensa

1. [Guion de demo](demo-final-sprint-3.md).
2. Este índice de evidencia.
3. [Aceptación web y Sandbox](verificacion-aceptacion-web-sandbox.md).
4. [Aceptación backend](aceptacion/informe-aceptacion-final.md).
5. [Matriz de trazabilidad](aceptacion/matriz-trazabilidad-backend.md).
6. [Registro de defectos](aceptacion/registro-defectos.md).
7. [Arranque y recuperación](entorno-local.md).
