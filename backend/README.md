# CloudCoffee Backend

Backend de CloudCoffee construido con arquitectura de microservicios.

La [guía de eventos durables (INT2-64)](docs/eventos-durables.md) documenta las
transacciones y publicadores de Order/Catalog, recuperación, configuración y pruebas.

La [integración CI de Catalog y Order (INT2-103)](docs/integracion-ci-catalog-order.md)
explica la cobertura con PostgreSQL y RabbitMQ reales, el pago simulado sin proveedor
externo y los comandos equivalentes para reproducir la prueba localmente.

El contrato objetivo de Sprint 3 para Payment y Mercado Pago sandbox está en
[Payment (INT2-108)](docs/payment-service.md), con OpenAPI, eventos y decisión de
arquitectura. El contrato del simulador de INT2-50 se conserva como historial;
consultar el estado de implementación antes de integrar un cliente.

El contrato objetivo de administración para los cuatro roles (cuentas, catálogo,
stock, ventas y comprobantes) está en [Administración (INT2-109)](docs/administracion.md),
con matriz de permisos, OpenAPI, eventos y decisión de arquitectura.

Las [pruebas de aislamiento por usuario, rol y cafetería (INT2-59)](docs/aislamiento-acceso.md)
recorren esa matriz en todas las APIs y documentan lo que se corrigió al aplicarlas.

INT2-110 incorpora el [módulo base Payment](payment-service/README.md), su esquema
propio, ejecución Compose y CI. El proveedor permanece deshabilitado y el webhook
falla cerrado hasta INT2-111/112; Order conserva su flujo actual hasta INT2-113.

## Stack

- Java 21 LTS
- Spring Boot 4.0.8
- Maven
- Spring Cloud Gateway
- PostgreSQL 16
- RabbitMQ 3.13
- Docker / Docker Compose

## Estructura

```text
backend/
├── common-errors/
├── common-security/
├── api-gateway/
├── auth-service/
├── catalog-service/
├── order-service/
└── notification-service/
```

### Historial operacional de notificaciones (INT2-67)

`GET /v1/notifications` (Gateway) y `GET /notifications` (acceso directo al
servicio) exigen un JWT válido con rol `SUPER_ADMIN`. El Gateway aplica la regla
antes de enrutar y el servicio la vuelve a aplicar como defensa en profundidad;
`CLIENTE`, `CAJERO` y `ADMIN_CAFETERIA` no pueden consultar registros globales.
La respuesta conserva la paginación de Spring Data (`page` y `size`). El payload
elimina recursivamente campos de tokens y credenciales, y los detalles de error
se saneán antes de persistirse y de responder. Los tokens de verificación y
recuperación no se escriben en el historial global ni en los mensajes de log;
los fallos SMTP se registran sin propagar el detalle del proveedor.

### Tokens de dispositivos para notificaciones push (INT2-114)

`POST /v1/notifications/device-token` registra y
`DELETE /v1/notifications/device-token` elimina el token del cuerpo
`{ "token": "...", "plataforma": "android" | "ios" }`. Ambas rutas requieren un
JWT y el propietario siempre se toma de `sub`; no aceptan un usuario indicado
por el cliente. `tipoToken` es opcional: por omisión se asigna `FCM` a Android y
`APNS` a iOS, de acuerdo con `getDevicePushTokenAsync()` de Expo. Puede enviarse
`"tipoToken": "FCM"` en iOS si el token proporcionado es una registration token
FCM válido; Android solo acepta FCM y APNs exige un token hexadecimal de 64
caracteres.

Los tokens son únicos globalmente mediante su hash. Repetir el alta es idempotente;
si el mismo token se registra con otra sesión, se transfiere al usuario del último
JWT autenticado. Cada dispositivo es independiente: una rotación crea el token
nuevo y el cliente debe dar de baja el anterior explícitamente; otros dispositivos
del usuario permanecen registrados. La baja repetida o de un token que no
pertenece a ese usuario responde `204` sin revelar su propietario. El historial
operacional `GET /v1/notifications` continúa siendo exclusivo de `SUPER_ADMIN`.

Expo entrega actualmente un token APNs en iOS. Ese registro queda distinguido de
FCM, pero no puede usarse para enviar mediante Firebase Cloud Messaging: las
notificaciones FCM a iOS dependen de que el cliente registre un token FCM válido.
Esta limitación no abre ni modifica el historial global y no cambia el cliente
mobile en esta entrega.

### Push FCM de compras y reposición (INT2-115)

Notification encola una entrega por evento, canal FCM y dispositivo del
`clienteId` del evento de compra/retiro. La navegación usa `data.url` con las
rutas internas que consume la app (`/(cliente)/mis-compras`,
`/(cliente)/orden/{ordenId}` y `/(cliente)/producto/{productoId}`). El evento
genérico `catalog.stock.actualizado.v1` continúa publicándose solo por WebSocket.
El push de reposición solo procesa `catalog.producto.disponible.v1` y los UUID
incluidos en `payload.destinatarios`; no consulta ni expande seguidores.

FCM está desactivado por omisión. Para habilitarlo en Docker, configurar
`FCM_ENABLED=true`, montar el archivo de credenciales de Firebase Admin fuera
del repositorio y asignar a `FCM_CREDENTIALS_FILE` la ruta del archivo dentro
del contenedor; alternativamente, inyectar el JSON mediante un gestor de secretos
en `FCM_CREDENTIALS_JSON`. No guardar ni versionar el JSON de cuenta de servicio.
`FCM_DISPATCH_MS`
controla el intervalo del despachador (5 s por omisión). Si FCM está desactivado,
no se encolan pushes y correo/WebSocket mantienen su comportamiento.

El consumidor RabbitMQ persiste las entregas pendientes sin llamar a Firebase.
El worker ejecuta los envíos en segundo plano, con máximo 3 intentos para errores
transitorios, backoff de 30/60 segundos y estado independiente del historial del
evento. Un `UNREGISTERED` elimina el token inválido. Los logs identifican evento,
entrega y dispositivo por UUID; nunca imprimen el token ni el detalle del SDK.
La migración `V5__create_notification_push_deliveries.sql` crea esta cola durable.
Los errores permanentes y los reintentos agotados quedan como `FAILED`.

### Eventos WebSocket autorizados (INT2-80)

`/v1/notifications/ws` expone STOMP sobre SockJS a través del Gateway. El cliente
envía `Authorization: Bearer <JWT>` en el frame STOMP `CONNECT` (no en la URL).
Cada `SUBSCRIBE` se valida contra el propietario o la asignación vigente del
cajero; solo se aceptan destinos contractuales exactos, y los frames `SEND` a
destinos de negocio se rechazan. La conexión se cierra al vencer el JWT.

| Destino | Acceso |
|---|---|
| `/topic/orden/{ordenId}/estado` | Comprador propietario o cajero asignado a la cafetería. |
| `/topic/compra/{compraId}/estado` | Comprador propietario. |
| `/topic/cafeteria/{cafeteriaId}/ordenes` | Cajero asignado a esa cafetería. |
| `/topic/cafeteria/{cafeteriaId}/stock` | Comprador autenticado o cajero asignado. |

`WEBSOCKET_ALLOWED_ORIGINS` limita los orígenes permitidos sin comodines; por defecto
se admiten `http://localhost:3000` y `http://127.0.0.1:3000`. La autorización del comprador se alimenta
de los eventos de órdenes consumidos por notification-service y queda persistida
para poder validar suscripciones después de reinicios.

### Reconciliación de eventos tras reconexión WebSocket (INT2-81)

Al recuperar una sesión STOMP en `/v1/notifications/ws`, el cliente vuelve a
suscribirse a los destinos autorizados y ejecuta la consulta HTTP correspondiente
(`/v1/compras/{compraId}`, `/v1/orders/{ordenId}` o `/v1/orders`) para recuperar
transiciones ocurridas durante la desconexión. La combinación se realiza mediante
el campo monotónico `version`: los eventos con `eventId` ya procesado o `version`
anterior se descartan sin retroceder el estado, los saltos (`version > actual + 1`)
disparan una relectura HTTP y `notification-service` deduplica reentregas de
RabbitMQ por `eventId` preservando el `traceId` original en `notification_history`.

## Requisitos

- JDK 21
- Maven
- Git
- Docker y Docker Compose

## Compilar y probar

Desde `backend`, compilar todos los servicios y ejecutar las pruebas:

```bash
./auth-service/mvnw -f pom.xml clean verify
```

En PowerShell:

```powershell
.\auth-service\mvnw.cmd -f pom.xml clean verify
```

Para construir un servicio junto con su biblioteca compartida:

```bash
./auth-service/mvnw -f pom.xml -pl auth-service -am clean verify
```

`-pl` selecciona el servicio; `-am` incluye sus dependencias del repositorio.
Cada servicio conserva su proyecto Spring Boot y su JAR ejecutable independiente.
Las pruebas de los servicios con JPA usan H2 en memoria; PostgreSQL continúa siendo
la base de datos de ejecución normal.

## Ejecutar

Antes de ejecutar un servicio por separado, instalar la biblioteca compartida en
el repositorio Maven local (desde `backend`):

```bash
./auth-service/mvnw -f pom.xml -pl common-security -am install
```

```bash
cd auth-service
./mvnw spring-boot:run
```

### Catálogo de desarrollo (INT2-36)

El perfil `dev` de catalog-service agrega `db/seed/dev` a Flyway y carga un
catálogo reproducible: 2 campus, 5 cafeterías (abiertas, cerrada y en mantención),
4 categorías, 12 productos y 20 ofertas con precios y stock variados. Ningún otro
perfil lo carga. En Docker Compose se activa con `CATALOG_SPRING_PROFILES=docker,dev`
en `.env` (valor de `.env.example`); si la variable falta, se usa solo `docker`.

El seed es una migración repetible con UUID fijos: se reaplica sola al editarla y
no duplica filas. Al reaplicarse no toca el stock ni el estado de las ofertas que ya
existen, porque las reservas (INT2-51/74/75) los mantienen; para volver a los valores
del seed hay que recrear la base (`docker compose down -v`). Los UUID del primer campus, categoría y producto coinciden con
los ejemplos de Swagger. `DevCatalogSeedIntegrationTests` documenta los resultados
esperados de filtros, búsqueda y comparación de precios sobre estos datos.

### Reserva atómica de stock (INT2-51)

Catalog-service es dueño del stock y expone al order-service llamadas internas
protegidas por `X-Internal-Service-Token`:

| Operación | Ruta | Comportamiento |
|---|---|---|
| Reservar | `POST /internal/servicios/catalogo/reservas` | Recibe `orderId`, `offerId`, `quantity` y `attemptId` opcional; primera reserva responde `201`, repetición del mismo intento `200`. |
| Confirmar | `POST /internal/servicios/catalogo/reservas/{reservationId}/confirmar` | Confirma esa reserva vigente sin volver a descontar stock. |
| Liberar | `POST /internal/servicios/catalogo/reservas/{reservationId}/liberar` | Devuelve al inventario el stock de esa reserva pendiente una sola vez. |

Desde INT2-106, `orderId` + `offerId` + `attemptId` identifica un intento. Order debe
conservar un UUID de intento durante los reintentos de transporte; después de
compensar o vencer una reserva puede iniciar otra intención con un UUID nuevo.
La misma clave devuelve siempre la misma reserva, incluso `RELEASED` o `EXPIRED`;
cambiar su cantidad devuelve `409`. Una reserva `RESERVED` o `CONFIRMED` impide
crear otro intento para la misma orden/oferta (`409 RESERVA_INTENTO_CONFLICTIVO`),
aunque quede stock. Las operaciones se serializan bloqueando la oferta antes de
consultar/modificar sus reservas.

Compatibilidad: omitir `attemptId` (o enviarlo `null`) selecciona el intento legado
`00000000-0000-0000-0000-000000000000`. Las rutas anteriores
`/{orderId}/{offerId}/confirmar` y `/{orderId}/{offerId}/liberar` operan **solo sobre
ese intento legado**; no seleccionan el último intento. Para intentos explícitos,
Order debe guardar el `reservationId` de la respuesta y usar las rutas por ID.
Una confirmación/liberación tardía de una reserva histórica nunca modifica el
intento nuevo. La respuesta incluye `attemptId` además de los campos anteriores.

`V4__add_reservation_attempts.sql` conserva las filas existentes como intentos
legados y cambia la unicidad al triple anterior. Desplegar Catalog antes de que
Order empiece a enviar claves explícitas. Volver al binario anterior después de
crear múltiples intentos no es compatible con sus consultas por orden/oferta;
cualquier reversión de datos requiere conciliación previa, sin borrar historial.

Solo se admiten cantidades positivas y ofertas `AVAILABLE`
con producto `ACTIVE`, cafetería `OPEN` y stock suficiente. El descuento se ejecuta
en una actualización condicional de la base de datos, por lo que solicitudes
concurrentes no pueden reservar más unidades que las disponibles. La migración
`V2__create_stock_reservations.sql` persiste estado y vencimiento (cinco minutos por
defecto). Las reservas vencidas liberan stock mediante un proceso periódico y al
volver a operar sobre su oferta. Configuración opcional: `CATALOG_RESERVATION_TTL`
(duración ISO-8601, por ejemplo `PT5M`) y
`CATALOG_RESERVATION_EXPIRATION_SCAN_MS` (intervalo de revisión en milisegundos).

### Seguimientos de productos (INT2-116)

Persisten los productos que sigue un cliente para avisarle cuando vuelven a tener
stock. Requieren JWT de `CLIENTE`: el dueño se toma del `sub` y cualquier otro rol
recibe `403 ROL_NO_PERMITIDO`. El contrato coincide con el que ya consume la app
(`mobile/src/services/seguimientos.ts`).

| Endpoint (Gateway) | Respuesta |
|---|---|
| `GET /v1/catalog/seguimientos?page=0&size=100` | `200`, **arreglo** de seguimientos activos propios, del más reciente al más antiguo; total en `X-Total-Count` |
| `POST /v1/catalog/seguimientos` `{productoId, cafeteriaId}` | `201` con `Location` si se crea o reactiva; `200` con el mismo seguimiento si ya existía |
| `DELETE /v1/catalog/seguimientos/{id}` | `204`, también al repetirlo; `404` si es ajeno o no existe |

Cada seguimiento devuelve `{id, productoId, productoNombre, cafeteriaId,
cafeteriaNombre, creadoAt}`. Respuestas con `Cache-Control: no-store`.

- **Alcance:** sin `cafeteriaId` (o `null`) sigue el producto en cualquier cafetería;
  con `cafeteriaId`, esa cafetería debe ofrecerlo, aunque esté agotado.
- **Validaciones:** producto inexistente `404 PRODUCTO_NO_ENCONTRADO`; inactivo
  `409 PRODUCTO_INACTIVO`; cafetería que no lo ofrece o inexistente
  `404 OFERTA_NO_ENCONTRADA`; sin `productoId` `400 SOLICITUD_INVALIDA`; `page < 0` o
  `size` fuera de 1–100 `400 PAGINACION_INVALIDA`.
- **Unicidad:** un seguimiento por usuario, producto y cafetería. Repetir el alta,
  incluso en paralelo, devuelve el mismo registro. El general usa el UUID nulo en
  `cafeteria_key`, porque dos `NULL` no chocan en un índice único.
- **Baja lógica:** `deleted_at` hace idempotente el `DELETE`, y volver a seguir
  reactiva la misma fila (`V5__create_product_follow.sql`).

La app pide el listado sin `page` ni `size`; el tamaño por defecto de 100 entrega sus
seguimientos más recientes en una sola respuesta. Enviar los avisos de reposición
queda fuera de esta API.

### Personal por cafetería y cuentas de prueba (INT2-65)

Auth guarda la cafetería de cada `CAJERO` y `ADMIN_CAFETERIA` en
`asignaciones_cafeteria`. `cafeteria_id` es el UUID de catalog-service guardado por
valor: no hay FK ni tablas compartidas entre servicios.

**Autorización (alineada con el contrato de INT2-50).** Los servicios no confían en
claims de cafetería ni en datos de la UI. `CafeteriaAccess` (common-security) toma
del JWT solo la identidad (`sub`) y el rol, y consulta la asignación persistida en
Auth por un mecanismo interno autenticado:

- `GET /internal/servicios/asignaciones/{usuarioId}` en auth-service: `200`
  `{usuarioId, cafeteriaId}` para un `CAJERO` o `ADMIN_CAFETERIA` activo con
  asignación; `404` en cualquier otro caso.
- Solo acepta el encabezado `X-Internal-Service-Token` con el valor de
  `INTERNAL_SERVICE_TOKEN` (mínimo 32 caracteres). Sin token responde `401`; un JWT
  de usuario, incluso `SUPER_ADMIN`, recibe `403`. Sin token configurado, el
  mecanismo queda cerrado para todos. Gateway no lo expone: solo enruta `/v1/**`.
- No hay caché: quitar una asignación rige en la siguiente solicitud, sin esperar
  que venza el JWT.
- **Falla cerrado:** si Auth no responde, el acceso se niega (`403`).
- Ningún rol hereda permisos de personal por su nombre: clientes y `SUPER_ADMIN`
  reciben `403`.

El access token del personal con asignación sigue trayendo el claim `cafeteriaId`,
pero **solo como dato para la UI** (la app lo usa para mostrar su cafetería); no
autoriza nada. Si viene, el decodificador exige que sea UUID y que el rol sea de
personal. El registro público siempre crea un `CLIENTE` sin asignación e ignora
`rol` o `cafeteriaId` enviados.

Configuración: `INTERNAL_SERVICE_TOKEN` en auth-service y en cada servicio que
consulta (`catalog-service` y `notification-service`, ambos con `AUTH_SERVICE_URL`).
En Docker, Notification consulta `http://auth-service:8081` y espera a que Auth
esté saludable. Debe recibir el mismo token interno que Auth para validar cada
suscripción del cajero; una asignación ausente, otra cafetería o un error de Auth
continúan rechazando la suscripción. Para ejecución fuera de Docker configura
`AUTH_SERVICE_URL` con la URL alcanzable de Auth e `INTERNAL_SERVICE_TOKEN` con el
secreto compartido, sin incluir su valor en logs ni documentación. El mismo filtro
protege las reservas internas de catalog-service (INT2-51/74/75), así que
order-service necesitará el token cuando las invoque. Docker Compose
exige definirlo en `.env`; el valor de `.env.example` es solo para desarrollo.

Primer uso: `GET /catalog/cafeterias/{cafeteriaId}/ofertas`, inventario completo
de la cafetería (incluye ofertas agotadas).

Con `AUTH_SPRING_PROFILES=docker,dev` (valor de `.env.example`), Auth carga estas
cuentas verificadas, todas con contraseña `CafeDemo123!`:

| Correo | Rol | Cafetería |
|---|---|---|
| `comprador@cloudcoffee.dev` | `CLIENTE` | — |
| `cajero.central@cloudcoffee.dev` | `CAJERO` | Cafetería Central |
| `admin.central@cloudcoffee.dev` | `ADMIN_CAFETERIA` | Cafetería Central |
| `cajero.patio@cloudcoffee.dev` | `CAJERO` | Cafetería Patio Norte |
| `admin.patio@cloudcoffee.dev` | `ADMIN_CAFETERIA` | Cafetería Patio Norte |
| `cajero.sinasignar@cloudcoffee.dev` | `CAJERO` | sin asignación |
| `superadmin@cloudcoffee.dev` | `SUPER_ADMIN` | — (historial de notificaciones, INT2-67) |

Las cafeterías son las del seed de catálogo, así que conviene activar ambos perfiles
`dev`. Un cambio de asignación rige para la autorización en la siguiente solicitud;
el claim `cafeteriaId` que usa la UI se actualiza en el siguiente login o refresh.
`SUPER_ADMIN` no tiene cafetería y recibe `403` en las rutas de personal.

### Modelo de compras, órdenes e ítems (INT2-52)

`V4__complete_compras_ordenes_items.sql` amplía las migraciones V1–V3 existentes.
Una compra nueva se construye con órdenes por cafetería y snapshots de sus ítems:
oferta/producto, nombres, cantidad, precio unitario y subtotal. Los totales se
calculan desde esos snapshots; no hay joins ni claves foráneas hacia las bases de
Auth o Catalog. Los estados siguen el contrato INT2-50. Compra y órdenes comparten
el vencimiento de reserva de 15 minutos, tienen timestamps y bloqueo optimista
(`version` JPA empieza en 0; el DTO público deberá exponer `version + 1`).

Los importes conservan `BigDecimal`/`NUMERIC(12,2)` para compatibilidad con pagos,
con restricciones que exigen pesos CLP enteros entre 0 y 2.000.000.000, sin redondear.
Los pagos siguen exigiendo un importe positivo. Una compra cancelada tiene total
cobrable cero; sus órdenes/ítems y el pago conservan los importes históricos.
Hay unicidad por compra/cafetería y orden/oferta, índices para historial/pedidos y
claves foráneas que impiden borrar el historial con dependencias.

Al actualizar una base V3, V4 conserva compras, pagos e idempotencia. Deriva el
estado de las compras desde el pago existente (aprobado → pagado; rechazado →
cancelado con total cobrable cero) y el vencimiento desde `created_at`. No inventa
órdenes ni snapshots que la base anterior nunca guardó. Los datos de desarrollo
de pagos y el constructor mínimo de `Compra` se mantienen para INT2-53/76; la
creación completa de INT2-71 debe usar el constructor con órdenes. El seed solo
inserta compras ausentes, sin sobrescribir las ya existentes.

La migración rechaza importes históricos fraccionarios: deben revisarse antes de
desplegar, no redondearse automáticamente. No se modifican checksums de V1–V3.
Ante un rollback de aplicación se conserva V4; revertir el esquema requiere un
respaldo porque eliminar órdenes/snapshots perdería historial.

Las pruebas cubren persistencia completa desde una base vacía, actualización
V3→V4 con pagos e idempotencia, restricciones de la base y compatibilidad del pago
con las nuevas compras. Ejecutar desde `backend`:

```bash
./auth-service/mvnw -pl order-service -am clean verify
```

`ComprasUpgradeMigrationTests` usa un schema temporal aislado y admite las mismas
variables `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME` y
`SPRING_DATASOURCE_PASSWORD` que CI para verificar PostgreSQL 16. INT2-52 implementa
el modelo persistente e INT2-72 incorpora las consultas del comprador. Creación,
revisión, integración de reservas, outbox y aplicación del pago se completan en
INT2-71/73/64/77.

### Pagos simulados en order-service (INT2-53)

La migración `V2__create_compras_y_pagos.sql` crea `compras` (base mínima con
`usuario_id` del JWT y `monto_total` calculado por el servidor) y `pagos`, vinculados
por FK. La base restringe el estado a `PENDIENTE`, `APROBADO` o `RECHAZADO`, exige
montos positivos, admite **un solo pago por compra** (`UNIQUE (compra_id)`) y no
admite referencias repetidas de un mismo proveedor.

Transiciones válidas: solo `PENDIENTE → APROBADO | RECHAZADO`; los estados finales
no cambian. Repetir el mismo resultado no tiene efecto (reintentos del proveedor) y
un resultado contradictorio responde `409`. `@Version` impide que dos resultados
concurrentes se sobrescriban.

Conforme al contrato de INT2-50 (#112), una compra tiene como máximo un pago, que no
se reemplaza ni se reinicia: iniciar otro pago responde `409 PAGO_YA_INICIADO`
(`/problems/pago-ya-iniciado`) en cualquier estado, también tras un rechazo.
Los demás errores del servicio también llevan `code`: `COMPRA_NO_ENCONTRADA`,
`PAGO_NO_ENCONTRADO` y `ESTADO_INVALIDO` (transición no permitida). Para volver a intentar hay que crear
una compra nueva.

`PagoService.iniciarPago` solo recibe la compra: el importe sale de `monto_total`,
nunca del cliente. El proveedor queda detrás de la interfaz `PasarelaPago`;
`PasarelaPagoSimulada` (`SIMULADO`) solo entrega una referencia, y la simulación
del resultado y su consulta llegan con INT2-76.

### Simulación de pago y consulta (INT2-76)

Conforme al contrato de INT2-50 ([compra-pago-retiro.md](docs/compra-pago-retiro.md)):
escenarios deterministas, sin proveedor externo, tarjeta, Mercado Pago, `initPoint`
ni webhooks. Gateway enruta `/v1/compras/**` y `/v1/orders/**` a order-service.

| Endpoint | Respuesta |
|---|---|
| `POST /v1/compras/{compraId}/pago` | `201 Pago`, `Location: /v1/compras/{compraId}/pago`, `Cache-Control: no-store` |
| `GET /v1/compras/{compraId}/pago` | `200 Pago` con `Cache-Control: no-store`; `404 PAGO_NO_ENCONTRADO` si aún no existe |

El comando admite solo `{"escenario": "aprobar" | "rechazar" | "pendiente"}`;
cualquier otro campo (tarjeta, importe, estado) o valor responde `400`. Requiere
`Idempotency-Key` con un UUID por intención.

| Escenario | `estado` | `motivo` |
|---|---|---|
| `aprobar` | `aprobado` (o `pendiente` si Catalog no responde) | `aprobacion_simulada` (o `procesando_stock`) |
| `rechazar` | `rechazado` | `rechazo_simulado` |
| `pendiente` | `pendiente` | `escenario_pendiente` |

`Pago`: `pagoId, compraId, estado, motivo, montoTotal` (CLP entero)`, moneda: CLP,
simulado: true, proveedor: simulado, creadoAt, actualizadoAt, version`. Un resultado
inmediato se aplica antes de insertar el pago, con `version: 1`. Aprobar una compra
con reservas guarda primero la decisión, así que su resultado final trae `version: 2`.

- **Solo el CLIENTE propietario:** el dueño se toma del `sub` del JWT. Una compra
  ajena o inexistente responde `404`; otro rol, `403 ROL_NO_PERMITIDO`.
- **Idempotencia** (tabla `idempotencia`, única por usuario, método, ruta y clave):
  repetir la clave con el mismo cuerpo reproduce el código, el cuerpo y el `Location`
  originales, con `Idempotency-Replayed: true`, sin crear nada. La misma clave con
  otro escenario responde `409 IDEMPOTENCY_CONFLICT`.
- **Un pago por compra:** otra clave nunca crea un segundo pago ni resuelve uno
  pendiente; responde `409 PAGO_YA_INICIADO` y el pago no cambia. Un pendiente solo
  termina al vencer su reserva (INT2-77). Reintentar tras un rechazo exige otra compra.
- Los errores de dominio llevan las extensiones `code` y `traceId` del contrato.

### Resultado del pago sobre órdenes y reservas (INT2-77)

| Resultado | Pago | Compra y órdenes activas | Reservas |
|---|---|---|---|
| Aprobación | `aprobado` | `pagado`, con `retiroHasta` a 2 horas | Confirmadas antes de declarar la aprobación |
| Rechazo | `rechazado` | `cancelado`, compra con total 0 | Liberadas, con reintentos durables |
| Pendiente | `pendiente` | Sin cambios | Se conservan hasta `reservaExpiraAt` (15 minutos desde la creación) |
| Vencimiento | `rechazado`, motivo `reserva_vencida` | `cancelado`, compra con total 0 | Liberadas |

- **Aprobación durable:** el pago se guarda `pendiente` con motivo `procesando_stock`
  antes de llamar a Catalog. Si Catalog no responde, el comando devuelve ese `201` y
  `RecuperacionPagos` lo reanuda, también tras un reinicio.
- **Eventos:** `order.pago.resultado.v1`, `order.compra.estado-cambiado.v1` y
  `order.orden.estado-cambiado.v1` se guardan en `order_outbox` en la transacción del
  cambio, con `eventId` propio y el `traceId` de la operación original. El pago emite
  un evento al quedar pendiente y otro al resolverse. El vencimiento abre su propia traza.
- **Plazo:** pagar una compra con reservas vencidas responde `409 RESERVA_VENCIDA`.
  Las compras mínimas sin órdenes no tienen reservas, así que no vencen.
- **Configuración:** `cloudcoffee.pagos.scan-ms` (2000 por defecto) y
  `cloudcoffee.pagos.recovery-enabled`.

**Limitación conocida:** Catalog aún no ofrece la confirmación atómica por lote del
contrato de INT2-50, por lo que Order confirma las reservas de a una. Si el plazo se
cumple a mitad del recorrido, el pago se rechaza pero las reservas ya confirmadas no se
pueden liberar: Order lo registra como error para revisión manual. Las reservas comparten
vencimiento, así que el caso se limita a ese instante. Cerrarlo requiere el lote en Catalog.

`PagoService.registrarResultado` no tiene llamadores en producción y solo cambia el pago;
los flujos reales pasan por `ResultadoPagoService`.

Con `ORDER_SPRING_PROFILES=docker,dev` (valor de `.env.example`), order-service carga
compras de prueba para las cuentas de INT2-65:

| Compra | Dueño | Monto |
|---|---|---|
| `77777777-7777-4777-8777-777777777701` | `comprador@cloudcoffee.dev` | 3700 |
| `77777777-7777-4777-8777-777777777702` | `comprador@cloudcoffee.dev` | 900 |
| `77777777-7777-4777-8777-777777777703` | `cajero.central@cloudcoffee.dev` (ajena al comprador) | 1500 |

## Creación idempotente de compra (INT2-71)

`POST /v1/compras` crea una compra y una orden por cafetería, con importes del
Catálogo y propietario del JWT. Requiere `Idempotency-Key` UUID. Si una cafetería
no consigue reservar todos sus ítems, compensa esa orden y la deja en revisión;
mantiene las reservas de las demás. Los reintentos y la recuperación tras reinicio
conservan las mismas identidades y no duplican compras ni descuentos de stock.

Consultar [ejemplos HTTP, errores, recuperación y configuración](docs/creacion-compras.md).

## Confirmar/cancelar compras sin pago (INT2-73)

Order implementa las acciones `confirmar` y `cancelar` por compra y orden para el
CLIENTE propietario, con `Idempotency-Key`. La confirmación revalida precios y
reservas; la cancelación libera stock y recalcula el total. Si ya hay un pago,
responde `409 ESTADO_INVALIDO`; actuar sobre pagos queda para INT2-77.

Consultar [alcance, ejemplos, recuperación y eventos](docs/revision-compras.md).

## Consultas del comprador (INT2-72)

Order implementa `GET /v1/compras?page=0&size=20`, `GET /v1/compras/{compraId}`
y `GET /v1/orders/{ordenId}` a través del Gateway. Requieren JWT de `CLIENTE` y
filtran por el propietario de `sub`. El historial incluye órdenes con sus snapshots
y pago actual o `null`; recursos ajenos e inexistentes responden `404`.

La página empieza en cero, admite entre 1 y 100 compras (20 por defecto) y tiene
orden fijo por fecha e ID descendentes. Las lecturas usan `Cache-Control: no-store`
y no ejecutan pagos, vencimientos ni cambios de estado. Las compras mínimas
anteriores conservan `ordenes: []`.

Consultar [ejemplos HTTP, respuestas y errores](docs/consultas-compras.md).

## Listado y búsqueda de pedidos del cajero (INT2-78)

`GET /v1/orders?page=0&size=20` devuelve `PaginaOrdenes` de la cafetería que Auth
tiene asignada al `CAJERO`. La asignación se consulta en cada solicitud mediante
el mecanismo interno autenticado de INT2-65; requiere `INTERNAL_SERVICE_TOKEN`.
Los parámetros o encabezados del cliente y el claim `cafeteriaId` no autorizan.
Sin asignación o sin poder comprobarla se responde `403`; `CLIENTE`,
`ADMIN_CAFETERIA` y `SUPER_ADMIN` también reciben `403`.

Admite `estado` opcional en snake_case y búsqueda exacta por `codigoOrden`
(1–64 caracteres, quitando espacios exteriores y conservando mayúsculas).
Ambos filtros se combinan y se aplican también al conteo. Un código ajeno o
inexistente devuelve una página vacía. Para pedidos listos se usa
`estado=listo_para_retiro`; omitirlo permite consultar todos los estados.

La paginación empieza en cero, admite `size` de 1 a 100 (20 por defecto) y ordena
por `creadoAt DESC, id DESC`. Devuelve snapshots de órdenes e ítems con
`Cache-Control: no-store`, sin ejecutar transiciones ni validar o registrar retiros.
Esta entrega implementa el listado y su búsqueda; el detalle individual conserva
el acceso del comprador de INT2-72. Las pantallas de cajero pertenecen a INT2-62.

Ejemplos a través del Gateway:

```http
GET /v1/orders?page=0&size=20&estado=listo_para_retiro
Authorization: Bearer <jwt-cajero>

GET /v1/orders?codigoOrden=CC-000001
Authorization: Bearer <jwt-cajero>
```

Parámetros inválidos devuelven `400` con Problem Details; errores de dominio:
`PAGINACION_INVALIDA`, `ESTADO_INVALIDO`, `CODIGO_ORDEN_INVALIDO`,
`ROL_NO_PERMITIDO`, `USUARIO_INVALIDO` y `ASIGNACION_NO_AUTORIZADA`.
JWT ausente, vencido o inválido devuelve `401`.

`ConsultaOrdenesControllerTest` verifica comprador, dos cafeterías, claims obsoletos,
revocación y caída de Auth, búsqueda y paginación con ítems completos. Ejecutar
desde `backend`: `./auth-service/mvnw -pl order-service -am clean verify`.

## Preparación y credencial de retiro (INT2-54)

`POST /v1/orders/{ordenId}/listo` prepara una orden pagada de la cafetería
asignada al `CAJERO` en Auth. Requiere `Idempotency-Key` y cuerpo vacío.
La preparación, auditoría y evento de estado se guardan en una transacción.
Repetir la misma intención devuelve la respuesta original con
`Idempotency-Replayed: true`.

`GET /v1/orders/{ordenId}/qr` devuelve `{ordenId, codigo, expiraAt}` al
`CLIENTE` propietario o al `CAJERO` asignado, con `Cache-Control: no-store`.
El código contiene 32 bytes aleatorios en Base64URL. Las consultas conservan
el mismo código y el vencimiento establecido al aprobar el pago, que es de
dos horas. Las órdenes impagas, canceladas, entregadas o vencidas no permiten
consultar una credencial vigente.

Configurar `ORDER_PICKUP_ENCRYPTION_KEY` con 32 bytes en Base64, generados por
ejemplo con `openssl rand -base64 32`. Debe conservarse entre reinicios y ser
la misma en todas las instancias de Order. La migración V13 guarda el hash del
código y su representación cifrada con AES-256-GCM, junto al cajero y fecha de
preparación. El código solo se devuelve en la consulta privada de QR.
Sin una clave válida, la preparación responde `503` y revierte la operación.

`RetiroIntegrationTests` cubre el flujo de pago, preparación, consultas,
idempotencia, concurrencia, vencimiento y permisos. `CredencialesRetiroTest`
comprueba recuperación tras reinicio y rechazo de ciphertext alterado.

## Vencimiento y listado de órdenes no retiradas (INT2-126)

Order revisa periódicamente órdenes `pagado` y `listo_para_retiro`. En el instante
exacto `ahora >= retiroHasta`, las cambia a `no_retirado_pendiente_revision`. La
transición bloquea la misma compra que la entrega y usa un `UPDATE` condicionado:
si ambas compiten, solo entrega o vencimiento puede confirmarse. El nuevo estado
invalida inmediatamente la consulta, validación y uso del QR.

El vencimiento no libera reservas ni aumenta el stock: las unidades ya fueron
vendidas. El reingreso o descarte posterior pertenece a INT2-127. Estado, versión y
`order.orden.estado-cambiado.v1` se escriben en la misma transacción mediante el
outbox; si falla el evento, se revierte el estado y el siguiente barrido lo recupera.

El cajero consulta únicamente su cafetería, verificada contra Auth:

```http
GET /v1/orders?estado=no_retirado_pendiente_revision&page=0&size=20
Authorization: Bearer <jwt-cajero>
```

Puede combinar `codigoOrden` para una búsqueda exacta. Configuración opcional:

```dotenv
ORDER_PICKUP_EXPIRATION_ENABLED=true
ORDER_PICKUP_EXPIRATION_SCAN_MS=30000
ORDER_PICKUP_EXPIRATION_BATCH_SIZE=100
```

El índice parcial `idx_ordenes_retiro_vencido` mantiene acotado el barrido. Las
pruebas cubren límite exacto, repetición, recuperación tras fallo, carrera con la
entrega, stock intacto y aislamiento del listado por cafetería.

## OpenAPI y Swagger · API Sprint 1 (INT2-31)

El contrato objetivo del Sprint 2 está en
[Compra, pago simulado y retiro (INT2-50)](docs/compra-pago-retiro.md), con
[OpenAPI importable](docs/compra-pago-retiro.openapi.json) y
[ejemplos de eventos](docs/compra-pago-retiro.eventos.json). Define rutas, estados,
idempotencia, permisos y QR. Order implementa la creación, las consultas del comprador y el pago
simulado documentados arriba; estas rutas aún no se incorporan al Swagger de Sprint 1.

El backend mantiene el contrato para los equipos web y mobile. SpringDoc 3.1.1
lo genera desde los controladores y DTO de Auth y Catalog; Swagger UI se sirve
solo desde API Gateway, con las definiciones **Auth** y **Catálogo**.
No se necesita modificar las aplicaciones cliente para consultar la documentación.

### Habilitar en desarrollo

La documentación está desactivada por defecto. En el `.env` local, configurar:

```dotenv
OPENAPI_ENABLED=true
```

Desde la raíz del repositorio, reconstruir y recrear los tres procesos:

```bash
docker compose up --build -d auth-service catalog-service api-gateway
```

Compose propaga la variable a los tres servicios. No modificar las llaves JWT ni
borrar volúmenes. Para deshabilitarla, establecer `OPENAPI_ENABLED=false` y recrear
los mismos servicios. Los contratos, las rutas `/openapi/*` y Swagger dejan de
estar disponibles. Order y Notification no incorporan documentación en esta issue.

Al ejecutar sin Docker, definir `OPENAPI_ENABLED=true` en el entorno de **cada**
proceso (Gateway, Auth y Catalog), además de las variables JWT y de infraestructura
habituales. Activarla únicamente en Gateway no habilita los contratos de los servicios.

| Ejecución | Swagger UI (puerto predeterminado del host) |
| --- | --- |
| Docker Compose: Gateway tiene `SERVER_SSL_ENABLED=false` | http://localhost:18080/swagger-ui.html |
| Gateway ejecutado directamente: HTTPS habilitado por defecto | https://localhost:18080/swagger-ui.html |

Si se cambia el puerto publicado o el protocolo, usar el mismo origen del Gateway.
El servidor OpenAPI es relativo (`/v1`): “Try it out” usa automáticamente ese
protocolo, host y puerto, sin enviar solicitudes a los puertos internos.

### Consultar y probar

1. Abrir Swagger y elegir **Auth** o **Catálogo** en “Select a definition”.
2. Expandir una operación para consultar parámetros, ejemplos, validaciones,
   respuestas y códigos de error. Todos los ejemplos son ficticios.
3. Para operaciones protegidas, iniciar sesión con una cuenta local verificada,
   copiar `accessToken` y pulsar **Authorize** en la definición elegida. Pegar solo
   el token, sin el prefijo `Bearer`; Swagger genera el encabezado.
4. Pulsar **Try it out** y **Execute**. Estas solicitudes ejecutan operaciones
   reales en el backend de desarrollo y consumen las cuotas del Gateway.

Los contratos JSON también se pueden consultar sin JWT cuando están habilitados:

| Definición | Ruta en Gateway |
| --- | --- |
| Auth | `/openapi/auth` |
| Catálogo | `/openapi/catalog` |

Para guardarlos desde el entorno Compose:

```bash
curl --fail http://localhost:18080/openapi/auth -o auth-openapi.json
curl --fail http://localhost:18080/openapi/catalog -o catalog-openapi.json
```

Estas rutas admiten únicamente `GET` y `HEAD`. Auth y Catalog también generan
`/v3/api-docs` y `/v3/api-docs.yaml` directamente, pero los contratos usan `/v1` y
sus solicitudes de prueba deben ejecutarse desde el Gateway. Actuator y los
endpoints internos de mensajería quedan fuera de los contratos.

### Endpoints cubiertos

Todas las rutas siguientes incluyen el prefijo público `/v1` al usar Gateway.

| Método y ruta interna | Éxito | JWT requerido |
| --- | --- | --- |
| `POST /auth/register` | `201`, cliente registrado | No |
| `POST /auth/verificacion` | `200`, correo verificado | No |
| `POST /auth/verificacion/reenviar` | `202`, sin cuerpo | No |
| `POST /auth/login` | `200`, access token y refresh token | No |
| `POST /auth/refresh` | `200`, nuevo par de tokens | No |
| `POST /auth/logout` | `204`, sin cuerpo | Sí |
| `GET /auth/users/me` | `200`, perfil propio | Sí |
| `PATCH /auth/users/me` | `200`, perfil actualizado | Sí |
| `PATCH /auth/users/me/password` | `200`, sin cuerpo | Sí |
| `POST /auth/password/recovery` | `202`, sin cuerpo | No |
| `POST /auth/password/reset` | `204`, sin cuerpo | No |
| `GET /catalog/campus` | `200`, lista con cafeterías | No |
| `GET /catalog/categorias` | `200`, lista de categorías | No |
| `GET /catalog/productos` | `200`, página de productos | Sí |
| `GET /catalog/productos/{id}/ofertas` | `200`, lista por precio ascendente | Sí |
| `GET /catalog/cafeterias/{cafeteriaId}/ofertas` | `200`, inventario de la cafetería asignada | Sí (personal) |

Logout (INT2-23), perfil (INT2-24) y cambio de contraseña (INT2-25) ya están
integrados en la base actual; no quedan endpoints pendientes de la lista mínima
de INT2-31. El mapping interno de perfil es `/auth/users`, porque Gateway elimina
`/v1` antes de reenviar. Esta documentación conserva las reglas actuales de JWT,
aunque el controlador de catálogo se denomine “PublicCatalogController”.

Productos requiere `campusId` y admite `categoriaId`, `q`, `page`, `size` y `sort`.
`q` busca en nombre y descripción sin distinguir mayúsculas. La página empieza
en cero, usa 20 elementos por defecto y admite hasta 2000. Se conserva la
serialización actual de `Page`, incluidos `content`, `pageable`, `sort`, `number`,
`size`, `totalElements`, `totalPages`, `first`, `last`, `numberOfElements` y `empty`.
Las búsquedas y ofertas sin coincidencias devuelven una página/lista vacía.

### Errores y particularidades del contrato actual

Los errores usan `application/problem+json` (RFC 9457), con `type`, `title`,
`status`, `detail`, `instance` y `timestamp`. Los errores de validación de campos
incluyen `errors`, una lista de `{field, message}` sin valores rechazados.
`instance` corresponde al proceso que genera el error: los errores reenviados de
Auth/Catalog conservan la ruta interna, y el rate limit del Gateway usa `/v1`.

Swagger documenta los errores principales de cada operación: validación `400`,
credenciales/JWT/refresh inválidos `401`, cuenta sin verificar `403`, cuenta
inexistente en reenvío `404`, conflictos `409`, formato de entrada `415` y errores
internos `500`. En las rutas públicas no se necesita JWT; enviar un Bearer inválido
sigue produciendo `401`.

Login, recuperación y reenvío incluyen `429` y el encabezado **Retry-After**
(segundos), producidos exclusivamente por el Gateway. Véase la sección de rate
limiting para las cuotas y su configuración.

La documentación refleja estas diferencias ya existentes: cambio de contraseña
exige un mínimo de 6 caracteres, mientras registro y reset exigen 8. En perfil, una
contraseña actual incorrecta produce `401` y un usuario no encontrado produce `404`.

Revocación de sesiones: logout revoca solo el refresh token del dispositivo.
Refresh rota su token. Reset y cambio de contraseña de perfil revocan todos los
refresh tokens del usuario en la misma transacción que actualiza el hash. En todos
los casos los access tokens ya emitidos son JWT stateless y **siguen vigentes hasta
su expiración** (`cloudcoffee.jwt.access-token-ttl`, 15 minutos por defecto); al
expirar, el cliente no puede renovarlos y debe iniciar sesión de nuevo.

### Verificación

Desde `backend`, ejecutar:

```bash
./auth-service/mvnw -f pom.xml clean verify
```

Las pruebas comprueban documentación habilitada/deshabilitada, campos y schemas,
respuestas vacías, restricciones JWT, paginación real, rutas de proxy, UI/configuración
de Swagger y errores del servicio remoto. Se mantienen las pruebas de CORS,
rate limiting y los flujos previos.

## JWT RS256 (INT2-14)

Antes de iniciar, generar un par RSA local desde la raíz del repositorio con OpenSSL:

```bash
mkdir secrets
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out secrets/jwt-private.pem
openssl pkey -in secrets/jwt-private.pem -pubout -out secrets/jwt-public.pem
```

La privada usa PEM PKCS#8 (`BEGIN PRIVATE KEY`); la pública usa PEM X.509
(`BEGIN PUBLIC KEY`). `secrets/` queda fuera del contexto de build de Docker y de
Git. Los archivos `.pem` y `.key` también se excluyen de Git y de las imágenes.
No sobrescribir un par existente: cambiarlo invalida los JWT firmados con él.

Docker Compose monta ambos archivos en Auth mediante `secrets`; Gateway, Catalog,
Order y Notification reciben **únicamente la pública**. Las rutas del host se
configuran con `JWT_PRIVATE_KEY_FILE` y `JWT_PUBLIC_KEY_FILE` en `.env`.
No copiar la privada a imágenes, recursos del classpath ni otros servicios.

### Permisos de la privada en Docker

Después de generar las llaves, basta con `docker compose up --build -d`: no se
necesitan `chmod` ni `chown` manuales sobre la privada del host. Compose conserva
los permisos de los secretos basados en archivos; configurar `uid`, `gid` o
`mode` en ese montaje no resuelve esa limitación.

Auth usa el target `auth-runtime` del Dockerfile. Su entrypoint comienza como
root **solo para preparar la llave**: lee `/run/secrets/jwt_private_key` y crea
una copia en `/run/cloudcoffee-jwt/jwt_private_key`, dentro del `tmpfs` exclusivo
del contenedor. La copia pertenece a `spring:spring`, tiene permiso `0400` y su
directorio tiene permiso `0700`. El archivo original permanece de solo lectura,
sin cambiar su propietario, contenido ni permisos, incluso si tiene modo `0600`
o `0400` y pertenece a otro UID.

Luego `exec su-exec spring:spring` inicia Java como PID 1, sin privilegios de root;
`no-new-privileges` impide recuperarlos mediante ejecutables setuid. El tmpfs se
vuelve a preparar en cada arranque y su contenido desaparece al detener el
contenedor. La copia no se escribe en la imagen ni en un volumen persistente
(el manejo de swap del host sigue siendo responsabilidad del entorno).
Si falta el tmpfs o la privada está ausente, vacía o no puede leerse, Auth falla
antes de iniciar Java. Gateway y los demás servicios conservan el target por
defecto `service-runtime`, el usuario `spring` y únicamente la llave pública.

La preparación funciona con archivos que el motor Docker pueda montar y leer;
no evita restricciones externas como ACL del host o políticas de SELinux.

Prueba reproducible desde la raíz, con Docker disponible y una shell POSIX
(por ejemplo Git Bash en Windows con Docker Desktop usando contenedores Linux):

```bash
sh backend/docker/test-jwt-permissions.sh
```

La prueba usa un volumen temporal con una llave ficticia, modos `0400`, `0600`
y `0644`, y UID/GID ajenos a `spring`. Comprueba lectura, propietario y permisos
de la copia, ejecución sin root, reinicios, conservación del origen y rechazo
cuando falta la llave o el tmpfs. No necesita PostgreSQL, RabbitMQ ni llaves reales.

### Ejecución sin Docker y contrato JWT

Al ejecutar sin Docker, configurar `JWT_PUBLIC_KEY_LOCATION` en cada proceso y
`JWT_PRIVATE_KEY_LOCATION` **solo en Auth**. Usar URLs de archivo absolutas, por
ejemplo `file:/ruta/secrets/jwt-public.pem` o `file:/C:/ruta/secrets/jwt-public.pem`.
El arranque falla si falta la llave pública, es inválida o tiene menos de 2048 bits;
Auth también falla si falta la privada o no corresponde al mismo par.

`JwtTokenService.emitir(Usuario)` firma el identificador persistido (`sub`) y el
rol real del usuario (`role`: `CLIENTE`, `CAJERO`, `ADMIN_CAFETERIA`, `SUPER_ADMIN`),
con fecha de emisión (`iat`) y vencimiento (`exp`). La duración predeterminada es
15 minutos, configurable mediante `cloudcoffee.jwt.access-token-ttl` (por ejemplo
`PT15M`). `LoginService` autentica y comprueba la verificación del correo antes
de emitir el JWT; `RefreshTokenService` lo renueva al rotar un refresh token vigente.
Los contratos de login, refresh y logout se detallan en la sección OpenAPI.

`common-security` valida la firma RS256, el vencimiento sin tolerancia posterior a
`exp`, `nbf` cuando existe, `sub` no vacío y un `role` reconocido. Convierte el rol
en una autoridad `ROLE_<rol>`. No usa cookies ni sesiones. Gateway valida antes de
reenviar y conserva el Bearer original; cada microservicio vuelve a verificarlo,
incluso cuando se accede directamente a su puerto. Un token ausente en una ruta
protegida o un Bearer inválido devuelve **401** con el contrato RFC 9457 existente.

Se mantienen públicos estos métodos y rutas (anteponer `/v1` al usar Gateway):

| Método | Ruta interna |
| --- | --- |
| POST | `/auth/register`, `/auth/login`, `/auth/refresh` |
| POST | `/auth/verificacion`, `/auth/verificacion/reenviar` |
| POST | `/auth/password/recovery`, `/auth/password/reset` |
| GET, HEAD | `/catalog/campus`, `/catalog/categorias` |

Los endpoints de monitoreo de todos los servicios (`GET`/`HEAD`
`/actuator/health` y `/actuator/info`) conservan su acceso público directo. Solo
se expone el estado general, sin detalles de componentes internos; no se agrega
una ruta de Gateway para inspeccionar los Actuator de otros servicios.

La lista mantiene el contrato previo del Gateway; no crea endpoints que todavía
no estén implementados. Todas las demás rutas de los microservicios requieren JWT,
incluido `/internal/test/events` cuando está habilitado. Los preflight CORS siguen
resolviéndose en Gateway sin JWT. Una petición pública **sin Bearer** es anónima;
si envía un Bearer inválido se rechaza con 401.

Las pruebas generan llaves temporales, sin credenciales versionadas. `clean verify`
comprueba firma y roles emitidos por Auth, rechazo de tokens vencidos, adulterados,
firmados por otra llave o algoritmo, claims obligatorios, acceso directo a cada
servicio, rutas públicas, propagación del token, CORS y los flujos previos del backend.

## Logout por dispositivo (INT2-23)

Enviar `POST /v1/auth/logout` al Gateway (o `POST /auth/logout` directamente a Auth)
con `Authorization: Bearer <accessToken>` y el refresh token actual del dispositivo:

```json
{"refreshToken": "<refreshToken>"}
```

La respuesta es `204 No Content`. Auth comprueba que el token sea de tipo `REFRESH`
y pertenezca al usuario del JWT, y registra su revocación. Otras sesiones conservan
sus refresh tokens. Repetir el logout con el mismo token devuelve `204` sin cambiar
la revocación; intentar renovarlo devuelve `401`. Logout y refresh bloquean la misma
fila durante la transacción para serializar operaciones sobre ese token.

Sin JWT válido se devuelve `401`; un refresh token inexistente, de otro usuario o
de otro tipo también devuelve `401`. Un cuerpo sin refresh token devuelve `400`.
El access token conserva su vencimiento original; este endpoint revoca el refresh
token de la sesión y no agrega una lista de revocación de JWT.

## CORS en API Gateway

El Gateway gestiona CORS para `/v1/**`; los microservicios no necesitan configurar CORS.
Define `CORS_ALLOWED_ORIGINS` con los orígenes exactos del frontend, separados por comas:

```dotenv
# Desarrollo: ajustar el puerto al del frontend.
CORS_ALLOWED_ORIGINS=http://localhost:3000
# Producción: reemplazar por el dominio real del frontend.
# CORS_ALLOWED_ORIGINS=https://app.example.com
```

Docker Compose toma esta variable del archivo `.env`. Al ejecutar el Gateway directamente,
debe estar definida en su entorno. Si está vacía, no se autorizan solicitudes entre orígenes;
los comodines (`*`) impiden el arranque. Cada origen incluye protocolo, host y puerto si aplica,
sin rutas ni barra final.

El Gateway responde los preflight `OPTIONS` sin exigir autenticación ni enviarlos al
microservicio. Permite los métodos `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` y `OPTIONS`,
los encabezados `Authorization`, `Content-Type`, `Accept` e `Idempotency-Key`, y expone
`Location`, `Idempotency-Replayed` y `Retry-After` a los orígenes configurados. No habilita
cookies entre orígenes y las rutas protegidas conservan su requisito de autenticación.

## Rate limiting en API Gateway (INT2-16)

Bucket4j limita únicamente estos `POST`, con una cuota independiente por IP y ruta:

| Ruta pública | Capacidad inicial | Recarga completa | Variables de entorno |
| --- | --- | --- | --- |
| `/v1/auth/login` | 5 | 1 minuto | `RATE_LIMIT_LOGIN_CAPACITY`, `RATE_LIMIT_LOGIN_REFILL_PERIOD` |
| `/v1/auth/password/recovery` | 3 | 15 minutos | `RATE_LIMIT_PASSWORD_RECOVERY_CAPACITY`, `RATE_LIMIT_PASSWORD_RECOVERY_REFILL_PERIOD` |
| `/v1/auth/verificacion/reenviar` | 3 | 15 minutos | `RATE_LIMIT_VERIFICATION_RESEND_CAPACITY`, `RATE_LIMIT_VERIFICATION_RESEND_REFILL_PERIOD` |

Configurar las variables en `.env` para Docker Compose o en el entorno del Gateway
cuando se ejecuta por separado. Los periodos aceptan `Duration`, por ejemplo `PT1M`
o `PT15M`. Las propiedades equivalentes son
`cloudcoffee.rate-limit.<login|password-recovery|verification-resend>.capacity`
y `.refill-period`. Capacidades y periodos deben ser positivos; una configuración
inválida impide el arranque. Los cambios requieren reiniciar el Gateway.

Cada intento consume un token antes de autenticar o reenviar, incluso si Auth
rechaza el login o el cuerpo es inválido. Al agotarse la cuota, el Gateway devuelve
**HTTP 429**, `application/problem+json` con el contrato RFC 9457 existente y
`Retry-After` en segundos redondeados hacia arriba. La solicitud bloqueada no llega
a Auth. La cuota vuelve a llenarse al terminar cada periodo desde su creación.
Los demás endpoints, métodos y preflight CORS conservan su comportamiento.

La IP se obtiene de `getRemoteAddr()`; el filtro no interpreta `X-Forwarded-For`
ni `Forwarded`. Si se despliega detrás de un proxy, la infraestructura debe
establecer la IP real exclusivamente desde proxies confiables antes del filtro.
Sin esa configuración, los clientes detrás del proxy comparten su cuota.

Los buckets viven en memoria en cada instancia del Gateway, se eliminan tras un
periodo sin uso y se reinician con el proceso. No comparten cuotas entre réplicas.
Esta protección se aplica al acceso a través del Gateway; los puertos internos de
Auth deben quedar restringidos a la infraestructura del backend.

## Paquetes

Los servicios utilizan la raíz:

```text
cl.cloudcoffee
```

Ejemplos:

```text
cl.cloudcoffee.auth
cl.cloudcoffee.catalog
cl.cloudcoffee.order
cl.cloudcoffee.notification
cl.cloudcoffee.gateway
```
