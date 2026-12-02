# Guion de demo final — backend y web (INT2-70)

Este guion demuestra el alcance final de CloudCoffee con datos y cuentas de
prueba. La demostración web desplegada utiliza Mercado Pago Checkout Pro
Sandbox; el simulador de `order-service` se conserva para pruebas internas,
fallos deterministas y ejecución local reproducible.

## 1. Preparación responsable

No usar compradores, tarjetas, correos, tokens FCM ni credenciales de
producción. Las contraseñas y secretos de Sandbox se cargan desde el entorno y
nunca se muestran en pantalla, consola, capturas o documentos versionados.

Antes de presentar:

```bash
git rev-parse HEAD
curl --fail https://api-cloudcoffee.inf.uct.cl/actuator/health
curl --fail --head https://cloudcoffee.inf.uct.cl
./scripts/collect-demo-evidence.sh --public
```

Abrir previamente, en perfiles de navegador separados:

| Rol | Cuenta de prueba | Pantalla inicial |
| --- | --- | --- |
| Cliente | `comprador@cloudcoffee.dev` | `/catalogo` |
| Cajero | `cajero.central@cloudcoffee.dev` | `/cajero` |
| Administrador de cafetería | `admin.central@cloudcoffee.dev` | `/admin` |
| Superadministrador | `superadmin@cloudcoffee.dev` | `/superadmin` |

La contraseña de los fixtures se obtiene del entorno seguro de la demo. No se
escribe en este documento. Los datos locales equivalentes están descritos en
[fixtures-desarrollo.md](fixtures-desarrollo.md).

## 2. Guion cronometrado (12 minutos)

### 0:00–0:45 — Versión y salud

1. Mostrar el SHA recolectado y las URLs evaluadas.
2. Abrir la web HTTPS.
3. Mostrar que Gateway responde `UP`.
4. Explicar que el navegador entra siempre por API Gateway; no consume los
   puertos internos de los microservicios.

Frase clave:

> Esta demo está asociada a una versión exacta. La existencia de una pantalla
> no se cuenta como evidencia: cada recorrido termina en una respuesta y un
> estado persistido verificable.

### 0:45–2:00 — Superadministrador

1. Iniciar sesión como `SUPER_ADMIN`.
2. Abrir gestión de campus y cafeterías.
3. Mostrar usuarios y asignaciones.
4. Abrir catálogo maestro, categorías y productos.
5. Señalar que el superadministrador tiene alcance global, pero no ejecuta las
   operaciones diarias del cajero.

Resultado esperado: campus, cafeterías, usuarios y catálogo cargan sin errores.

### 2:00–3:30 — Administrador de cafetería

1. Cambiar al perfil `ADMIN_CAFETERIA` de Cafetería Central.
2. Mostrar ofertas y modificación de precio/estado.
3. Mostrar inventario y un ajuste controlado con clave idempotente.
4. Mostrar ventas, resumen y detalle.
5. Intentar acceder a una cafetería ajena y mostrar el rechazo.

Resultado esperado: el administrador solo administra su cafetería. Si se hace
un ajuste durante la demo, revertirlo con una nueva intención documentada.

### 3:30–6:30 — Cliente, carrito y Checkout Pro Sandbox

1. Entrar como `CLIENTE`.
2. Seleccionar campus y buscar un producto.
3. Abrir el detalle y comparar ofertas de dos cafeterías.
4. Agregar productos de Central y Biblioteca al carrito.
5. Ir al checkout y crear la compra multi-cafetería.
6. Mostrar que Order calcula precios, genera una orden por cafetería y reserva
   stock.
7. Pulsar **Pagar con Mercado Pago**.
8. Completar Checkout Pro únicamente con comprador y tarjeta de prueba.
9. Volver por `/pago/retorno` y mostrar que la web consulta a Order.
10. Refrescar la página y comprobar que la compra no se duplicó.

Frase clave:

> Los parámetros de retorno no aprueban la compra. Payment concilia el pago y
> Order es quien confirma el estado y los efectos sobre las reservas.

Si Mercado Pago demora, mostrar `Pago en conciliación` y continuar con una
compra Sandbox ya conciliada registrada en
[verificacion-aceptacion-web-sandbox.md](verificacion-aceptacion-web-sandbox.md).
No se debe alterar el estado manualmente.

### 6:30–8:30 — Cajero, QR y entrega única

1. Entrar como el cajero asignado a Cafetería Central.
2. Abrir su tablero y localizar la orden pagada.
3. Marcarla lista para retiro.
4. En el perfil cliente, abrir la orden y mostrar el QR opaco y su vencimiento.
5. Validar el código desde el panel del cajero o ingresarlo manualmente.
6. Confirmar la entrega.
7. Repetir la intención o volver a usar el QR para mostrar que no existe una
   segunda entrega.
8. Señalar que otro cajero/cafetería no puede operar la orden.

Resultado esperado: la orden queda `ENTREGADO`; QR reutilizado o segunda
intención distinta produce conflicto y no modifica stock.

### 8:30–9:15 — Comprobante

1. Volver al historial del cliente.
2. Abrir la compra y descargar el comprobante de una orden pagada.
3. Mostrar que la respuesta es PDF y que contiene folio, cafetería, productos,
   monto y fecha.

Resultado esperado: el comprobante pertenece al cliente y se identifica como
documento interno sin validez tributaria.

### 9:15–10:30 — Pedido no retirado

1. Abrir **Pedidos no retirados** con personal de Cafetería Central.
2. Seleccionar una orden `NO_RETIRADO_PENDIENTE_REVISION`.
3. Elegir `REINGRESAR` para algunas unidades y `DESCARTAR` para otras.
4. Revisar el resumen y confirmar con una clave de intención estable.
5. Mostrar `NO_RETIRADO_FINAL` y el inventario actualizado.
6. Repetir la revisión para demostrar que el stock no aumenta dos veces.

Resultado esperado: solo las unidades aceptadas vuelven al catálogo; el
descarte no aumenta stock y no se genera reembolso automático.

### 10:30–11:30 — Eventos y notificaciones

1. Mostrar que una transición aparece en la web sin recarga completa y que la
   reconexión se reconcilia por HTTP.
2. Mostrar en Mailpit un correo dirigido a una cuenta ficticia.
3. Mostrar la evidencia de enrutamiento push con un token ficticio, sin exigir
   una aplicación móvil ni credenciales Firebase reales.
4. Relacionar el `traceId` del evento con Order, RabbitMQ y Notification.

Resultado esperado: correo, WebSocket y push se procesan por canales separados;
el fallo de uno no bloquea los demás.

### 11:30–12:00 — Cierre honesto

Mostrar:

- SHA y configuración no secreta;
- resultados backend (`1536` pruebas, sin fallos en la corrida registrada);
- resultados web (`308` pruebas en la aceptación Sandbox registrada);
- enlaces del índice de evidencia;
- defectos y límites aún abiertos.

Declarar explícitamente el límite operativo conocido: el secreto HMAC del
webhook de Mercado Pago debe permanecer sincronizado en Kubero. Mientras no lo
esté, la conciliación periódica acredita correctamente los pagos, pero el
webhook inmediato puede ser rechazado.

## 3. Contingencias durante la presentación

| Incidente | Acción correcta | Qué no hacer |
| --- | --- | --- |
| Checkout Pro demora | Mostrar conciliación y continuar con una compra Sandbox previamente registrada | Cambiar estados en base de datos |
| Webhook rechazado | Explicar el límite HMAC y mostrar la conciliación periódica | Afirmar que el webhook pasó |
| WebSocket se desconecta | Recargar o recuperar foco y mostrar reconciliación HTTP | Presentar datos antiguos como actuales |
| Correo externo no llega | Usar Mailpit con destinatario ficticio | Usar un correo personal |
| Cámara no disponible | Ingresar manualmente el token opaco | Decodificar el QR para autorizar |
| Servicio público no responde | Mostrar evidencia fechada y registrar el incidente | Simular una respuesta o esconder el fallo |

## 4. Checklist posterior

- Cerrar sesiones y pestañas que muestren información sensible.
- No subir archivos temporales de Sandbox ni tokens QR.
- Conservar únicamente evidencia sanitizada.
- Revertir cambios de precio/stock hechos para la demo.
- Registrar defectos reproducibles con resultado esperado y observado.
- Confirmar que ninguna tarjeta, contraseña, JWT o secreto aparece en capturas.
