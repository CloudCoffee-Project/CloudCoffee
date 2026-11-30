# Aislamiento por usuario, rol y cafetería · INT2-59

Pruebas cruzadas que verifican la matriz de acceso de `CLIENTE`, `CAJERO`, `ADMIN_CAFETERIA`
y `SUPER_ADMIN` en todas las APIs. No reemplazan las suites de cada endpoint: reutilizan sus
fixtures y su configuración de Spring (comparten el contexto en caché) y recorren las rutas
existentes con cada combinación de credencial.

| Servicio | Clase | Qué cruza |
| --- | --- | --- |
| Auth | `auth-service/.../AislamientoAccesoAuthTest` | JWT inválido × rutas protegidas; rol del token frente al persistido; cuenta desactivada o dada de baja con token vigente; administración por rol; asignación interna ausente/revocada. |
| Catalog | `catalog-service/.../AislamientoAccesoCatalogTests` | Rutas de superadministración, de administrador de cafetería, de personal (inventario y ajuste de stock) y de comprador (seguimientos) × cada rol, otra cafetería, asignación ausente/revocada/no verificable y rutas internas. |
| Order | `order-service/.../AislamientoAccesoOrderTests` | Las 19 rutas autenticadas (compras, pago, órdenes, boleta, QR, retiro y ventas) × JWT inválido, cada rol, otro comprador, otra cafetería, claim de cafetería falso, asignación ausente/no verificable y ruta interna. |
| Notification | `notification-service/.../AislamientoAccesoNotificationTests` | Dispositivo propio para todo rol; historial global solo `SUPER_ADMIN`; ninguna variante de la ruta de dispositivo abre el historial. |
| Payment | `payment-service/.../AislamientoAccesoPaymentTests` | El webhook solo con firma del proveedor (un JWT o el token interno no la reemplazan); preferencias internas solo con token de servicio. |

Gateway mantiene sus pruebas de ruteo y JWT en `GatewayRoutingTests`.

## Matriz verificada

| Recurso | CLIENTE | CAJERO | ADMIN_CAFETERIA | SUPER_ADMIN |
| --- | --- | --- | --- | --- |
| Perfil y baja propios (Auth) | Propio | Propio | Propio | Propio |
| Administración de cuentas (Auth) | 403 | 403 | Solo `CAJERO` de su cafetería; no invita otros roles ni reasigna | Global |
| Compras, pago, orden, boleta y QR (Order) | Solo propios; ajenos 404 | 403 (QR de su cafetería) | 403 | 403 |
| Pedidos, preparar, validar y entregar (Order) | 403 | Solo su cafetería; ajenos 404 | 403 | 403 |
| Ventas (Order) | 403 | 403 | Solo su cafetería; otra 403/404 | 403 |
| Seguimientos (Catalog) | Solo propios; ajenos 404 | 403 | 403 | 403 |
| Inventario y ajuste de stock (Catalog) | 403 | Su cafetería | Su cafetería | 403 |
| Ofertas y estado operativo (Catalog) | 403 | 403 | Su cafetería | 403 |
| Campus, cafeterías, categorías, productos e imágenes (Catalog) | 403 | 403 | 403 | Sí |
| Dispositivo (Notification) | Propio | Propio | Propio | Propio |
| Historial de notificaciones | 403 | 403 | 403 | Sí |
| `/internal/servicios/**` | 403 | 403 | 403 | 403 (solo token de servicio) |
| Webhook de Payment | Solo firma del proveedor, sin JWT | | | |

`SUPER_ADMIN` no hereda permisos de comprador ni de personal: sus permisos son explícitos.
El ajuste de stock se permite igual al cajero y al administrador de la cafetería.

## Reglas comunes comprobadas

* **JWT inválido → 401** en toda ruta protegida: malformado, vencido, otra llave u otro
  algoritmo, sin `exp`/`sub`/`role`, rol desconocido, `nbf` futuro, alterado, HMAC y
  `cafeteriaId` en un cliente o con formato inválido. Sin token también es 401.
* **El token entre servicios solo autentica `/internal/servicios/**`**: en una ruta de usuario
  es 401; un JWT de usuario en una ruta interna es 403; un token interno distinto es 401.
* **El rol y la cafetería salen de Auth, no del JWT**: un JWT bien firmado con un rol que la
  cuenta no tiene recibe 403 en Auth, y el claim `cafeteriaId` no amplía el acceso del personal.
* **Asignación ausente, revocada o no verificable → 403** (falla cerrado). Desactivar o dar de
  baja una cuenta de personal revoca su asignación interna; rige en la solicitud siguiente.
* **Cuenta inactiva**: Auth rechaza el refresh y ahora también el perfil propio con
  `403 CUENTA_INACTIVA` aunque el access token siga vigente. En los demás servicios el
  personal pierde el acceso al instante por la asignación; el `CLIENTE` conserva su access
  token hasta que expire (15 minutos), sin poder renovarlo.
* **Los rechazos no cambian datos**: las pruebas de Order verifican que la orden sigue lista,
  sin entrega registrada ni stock tocado; las de Catalog usan identificadores inexistentes
  en rutas que modifican, así el acceso permitido termina en 404 sin alterar el seed.

## Problemas encontrados y corregidos

* **Catalog publicaba la consulta interna de cafeterías bajo `/catalog/internal/...`.** Auth la
  llama en `/internal/servicios/catalogo/cafeterias/{id}`, recibía 404 y trataba la cafetería
  como inexistente: invitar o reasignar personal fallaba fuera de las pruebas (que simulan
  Catalog). Además, al quedar fuera del filtro interno, cualquier JWT podía leerla. Se movió a
  `InternalCafeteriaController`, bajo `/internal/servicios/**`; el contrato OpenAPI público
  de Catalog tiene dos rutas menos (34 tras sumar `productos-activos` de INT2-134).
* **El perfil propio no revisaba si la cuenta estaba activa.** Con un access token vigente, una
  cuenta desactivada podía cambiar su contraseña y una cuenta anonimizada podía volver a recibir
  nombre y teléfono. `PerfilService` ahora responde `403 CUENTA_INACTIVA`.
* **H2 cerraba la base de pruebas en clases largas (solo local).** El pool reducido de las
  pruebas de Auth y Order (`minimum-idle: 1`) podía quedarse sin conexiones y H2 en memoria
  borraba la base. Su `config/application.yml` de pruebas usa ahora
  `jdbc:h2:mem:${random.uuid};DB_CLOSE_DELAY=-1`; en CI sigue mandando `SPRING_DATASOURCE_URL`.

## Ejecución

```bash
cd backend
./mvnw -pl auth-service,catalog-service,order-service,notification-service,payment-service -am verify \
  -Dtest='AislamientoAcceso*' -Dsurefire.failIfNoSpecifiedTests=false
```

El job de CI de cada servicio las ejecuta junto al resto de su suite. Los reportes de Surefire
(`target/surefire-reports`) muestran cada combinación rechazada o permitida por nombre.
