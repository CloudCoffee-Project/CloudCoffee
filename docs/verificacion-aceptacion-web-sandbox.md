# Verificación de Aceptación Web de Cuatro Roles y Mercado Pago Sandbox (INT2-63 / INT2-61)

Fecha de ejecución: `2026-11-30` / `2026-12-01` (corrida inicial `2026-11-30T23:54Z` – `2026-12-01T03:43Z`; verificación final post-despliegue `2026-12-01T04:36Z` – `2026-12-01T04:52Z`)  
Rama base: `main` (`01cb311`, tras merge de PR `#269`) · Rama de evidencia final: `davidfernandez2024/int2-63-evidencia-final-sandbox`

## 1. Entorno, versiones y servicios evaluados

- **Frontend Web HTTPS (Kubero):** `https://cloudcoffee.inf.uct.cl`
- **API Gateway HTTPS (Kubero):** `https://api-cloudcoffee.inf.uct.cl` (`GET /actuator/health` -> `UP`, `GET /actuator/info` -> `api-gateway`)
- **Pipeline Kubero (`cloudcoffee`, fase `production`):**
  - `api-gateway`
  - `auth-service` (puerto interno `8081`, `CATALOG_SERVICE_URL=http://catalog-service-kuberoapp:80`)
  - `catalog-service` (puerto interno `8082`, redesplegado con fix `d509d1a`)
  - `order-service` (puerto interno `8083`, `ORDER_PAYMENT_PROVIDER=mercadopago_sandbox`, `PAYMENT_SERVICE_URL=http://payment-service-kuberoapp:80`, `ORDER_PICKUP_ENCRYPTION_KEY` AES-256 configurada)
  - `notification-service` (`GET /v1/notifications/ws/info` -> HTTP `200`, SockJS/WebSocket activo)
  - `payment-service` (puerto interno `8085`, `PAYMENT_PROVIDER=mercadopago_sandbox`, `PAYMENT_CHECKOUT_MODE=test-user`, `PAYMENT_WEBHOOK_PUBLIC_URL=https://api-cloudcoffee.inf.uct.cl/v1/payments/webhooks/mercadopago`, `PAYMENT_WEB_RETURN_URL=https://cloudcoffee.inf.uct.cl/pago/retorno`, redesplegado con fix `a54bf1d`)
  - `rabbitmq-host` (`rabbitmq-host-rabbitmq:5672`)
  - `web`
- **Suite reproducible creada:** `scripts/e2e_web_acceptance_four_roles.py` (Python 3 stdlib, sin registrar contraseñas, JWT ni tokens QR opacos).

---

## 2. Matriz de verificación por rol (API + Navegador Web)

### 2.1 Público y `CLIENTE` (`comprador@cloudcoffee.dev`)
| Flujo | Resultado | Evidencia observada |
|---|---|---|
| Catálogo público y comparación de precios | **PASS** | `/campus` muestra 2 campus (`Campus San Francisco`, `Campus San Juan Pablo II`); `/catalogo` carga 5 categorías y 9 productos; detalle de `Café americano` compara precios en orden ascendente: `Cafetería Biblioteca` (`$1.300`) y `Cafetería Central` (`$1.500`). |
| Perfil y recuperación de contraseña | **PASS** | `GET`/`PATCH` y restauración de `/v1/auth/users/me` (`HTTP 200`), `/perfil` renderiza datos de `Camila Compradora`; `/recuperar-contrasena` responde `HTTP 202`. |
| Guardas de baja propia (`POST /v1/auth/users/me/baja`) | **PASS** | Contraseña incorrecta rechazada con `401 CONTRASENA_INCORRECTA`; rol `CAJERO` bloqueado con `403`. |
| Stock insuficiente, carrito multi-cafetería, idempotencia y aislamiento | **PASS** | Cantidad sobre stock retorna `201 revision_requerida` con pago bloqueado (`409`) y cancelación limpia; compra multi-cafetería (`Cafetería Biblioteca` + `Cafetería Central`) crea 2 órdenes, replay idempotente (`Idempotency-Replayed: true`), lectura ajena (`comprador.b`) devuelve `404` en compra y pago, y cancelación libera reservas. |
| Checkout desde navegador Web (`https://cloudcoffee.inf.uct.cl/checkout`) | **PASS** | Tras habilitar `Idempotency-Key` en `Access-Control-Allow-Headers`, Chrome ejecutó `POST /v1/compras` (`201`, compra `378995b0-9a37-4ab4-86ae-ca39e2e16f8c`) y `POST .../cancelar` (`200`). |
| Retorno HTTPS autenticado y rechazo de parámetros manipulados (`/pago/retorno`) | **PASS** | En navegador autenticado como `comprador@cloudcoffee.dev` visitando `/pago/retorno?compraId=64cfe3e1-5ed0-42db-8e67-c782e770ba47&status=approved&collection_status=approved`, el frontend consultó `GET /v1/compras/...` (`200`) y `GET /v1/compras/.../pago` (`200`) y mostró `"Pago en conciliación"` / `"pendiente pago"` sin habilitar QR ni aprobación falsa. |
| Red, reintentos idempotentes y reconexión | **PARCIAL (corte offline en browser no simulable en sandbox)** | En API se verificaron reintentos idempotentes (`Idempotency-Replayed: true`, `409`), `/v1/notifications/ws/info` (`200`) y carga limpia de `/compras` (`30` compras); las pruebas de integración web (`CashierOrdersPage.test.tsx`, `CheckoutPage.test.tsx`, `ProductDetailPage.test.tsx`, `httpClient.test.ts`) validan reconexión STOMP y reconciliación HTTP (`308/308`). En navegador vivo `webview_browser` no soporta `setOffline` ni `page.route` para emular caída de red. |
| Boleta PDF por orden | **PASS** | `GET /v1/orders/467a52d8-e960-4009-8b7d-d8605118b013/boleta` devolvió `HTTP 200`, `application/pdf` (`10.706` bytes, cabecera `%PDF-`) tanto por API como desde `/compras`; usuario ajeno recibió `404`. |

### 2.2 `CAJERO` (`cajero.central@cloudcoffee.dev`, `cajero.sinasignar@cloudcoffee.dev`, `cajero.patio@cloudcoffee.dev`)
| Flujo | Resultado | Evidencia observada |
|---|---|---|
| Tablero de pedidos, inventario y aislamiento por cafetería | **PASS** | `/cajero` carga pedidos propios de `Cafetería Central`; `/cajero/inventario` muestra 8 ofertas; cajero sin asignación recibe `403`; consulta/acción sobre cafetería ajena (`Patio Norte`) devuelve `404`. |
| Guardas de rutas administrativas en navegador | **PASS** | Navegar como `CAJERO` a `/admin/ofertas` y `/superadmin/cafeterias` muestra `"Acceso restringido"` sin exponer datos. |
| Revisión de pedidos no retirados (`REINGRESAR` / `DESCARTAR`) | **PASS** | Orden `88888888-8888-4888-8888-888888888805` resuelta en modo mixto (`REINGRESAR`/`DESCARTAR`), replay devuelve `Idempotency-Replayed: true`, segunda clave bloqueada con `409`, cafetería ajena bloqueada con `404`. `/cajero/no-retirados` operativo en navegador. |

### 2.3 `ADMIN_CAFETERIA` (`admin.central@cloudcoffee.dev`)
| Flujo | Resultado | Evidencia observada |
|---|---|---|
| Ofertas, inventario (+1 / replay / -1) y bloqueo ajeno | **PASS** | `/admin/ofertas` y `/admin/inventario` cargan 8 ofertas de `Cafetería Central`; ajuste `+1` -> replay (`Idempotency-Replayed: true`) -> `-1` restaura stock exacto; cafetería ajena bloqueada con `403`. |
| Ventas, resumen y detalle | **PASS** | `/admin/ventas` y `/v1/orders/ventas` + `/resumen` + detalle devuelven `200` con 7 órdenes autorizadas (`$22.500`), solo de `Cafetería Central`. |
| Gestión de personal (`POST /v1/auth/admin/personal`) | **PASS (tras fix en Kubero)** | Inicialmente fallaba con `503 OPERACION_PENDIENTE` por falta de `CATALOG_SERVICE_URL` en `auth-service`. Tras configurar `CATALOG_SERVICE_URL=http://catalog-service-kuberoapp:80` en Kubero, devolvió `201 Created` para `Cafetería Central` (usuario temporal dado de baja con `200`) y `403` para `Patio Norte`. |

### 2.4 `SUPER_ADMIN` (`superadmin@cloudcoffee.dev`)
| Flujo | Resultado | Evidencia observada |
|---|---|---|
| Campus, cafeterías, usuarios, categorías y guardas 403 | **PASS** | `/superadmin/cafeterias` (5 cafeterías), `/superadmin/usuarios`, `/superadmin/ventas` (aviso informativo), `GET /v1/catalog/admin/categorias` (`200`), guardas `403` en endpoints ajenos (`admin -> cafeterias`, `cliente -> usuarios`, `superadmin -> orders/ventas`). |
| CRUD maestro de categoría y producto | **PASS** | Creación, edición con control optimista de versión, baja y reactivación (`200`/`201`) con limpieza final en baja. |
| Listado maestro de productos sin filtro `q` (`/superadmin/catalogo`) | **PASS (tras redespliegue PR #269)** | Antes del merge fallaba con `HTTP 500` sin `q`. Tras redesplegar `catalog-service` (`d509d1a`), `GET /v1/catalog/admin/productos?page=0&size=20` devolvió `HTTP 200` (`16` productos en API, `17` en navegador al validar `/superadmin/catalogo`, sin banners de error). |

---

## 3. Ejecución real de INT2-61 contra Mercado Pago Checkout Pro Sandbox

### 3.1 Primera ejecución (pre-despliegue `payment-service` `a54bf1d`, `00:30`–`00:35 -03:00`)
Se ejecutaron 3 compras reales (`64cfe3e1-5ed0-42db-8e67-c782e770ba47`, `ab694cee-5adf-49b9-9eba-feae74583d00`, `c40555b5-86eb-44bf-b89c-e84edaa064b7`). `payment-service` creó las 3 preferencias y la conciliación periódica consultó los 3 pagos y los publicó por RabbitMQ a `order-service`, pero todos quedaron en `requiere_conciliacion` (`motivo: entorno_discrepante`, `version: 3`) debido a **D1** (`live_mode: true` en modo `test-user`), además de **D5** (6 notificaciones webhook rechazadas por `hmac no coincide`).

### 3.2 Ejecución final post-despliegue (tras PR `#269` y configuración `ORDER_PICKUP_ENCRYPTION_KEY`, `04:36`–`04:52 UTC`)
Se generaron y ejecutaron **3 compras nuevas** con `ORDER_PAYMENT_PROVIDER=mercadopago_sandbox`:

| Escenario | `compraId` | Monto | `paymentId` / Preferencia MP | Replay / 2da clave | Retorno HTTPS y estado final observado |
|---|---|---|---|---|---|
| **1. Multi-cafetería** (Central + Biblioteca) | `b74475b8-16ae-45fd-9fac-1945505e6732` | `$3.900 CLP` | `4e0ad88b-6036-46e5-9441-3ed254bff12d` (`3891577246-a5a00c3e-...`) | Replay `true` / 2da clave `409` | `200` -> conciliado **`aprobado`** (`proveedor_confirmado`, v4) y compra **`pagado`** (v2); en navegador `/pago/retorno` mostró **`Pago aprobado`**. |
| **2. Compra adicional** (Central) | `0bf895a6-b1cc-4411-9064-982598a17816` | `$1.500 CLP` | `8e3a17b0-6321-49a3-890b-55378c967d65` (`3891577246-14c1b1b4-...`) | Replay `true` / 2da clave `409` | `200` -> Mercado Pago devolvió también pago aprobado durante la sesión del comprador de prueba -> **`aprobado`** / **`pagado`** (`CC-2D6E9AB2B5774C2BB317F49829EC0F74`). |
| **3. Compra adicional** (Central) | `80504812-56db-4b32-961b-e01c2c00d0c0` | `$1.500 CLP` | `41b08735-c69b-4df3-be3f-f76bdc2baf5a` (`3891577246-22148f83-...`) | Replay `true` / 2da clave `409` | `200` -> Mercado Pago devolvió también pago aprobado -> **`aprobado`** / **`pagado`** (`CC-078E8B37CF0646F4A6E18367054944E4`). |

- **Cumplimiento completo de punta a punta sobre orden aprobada (`b13ed720-f160-4772-b0bd-1a13273fee95` · `Cafetería Central` en compra `b74475b8-...`):**
  - Stock verificado en Catalog: `Café americano` Central `43 -> 40` (`reservadas: 0`), `Cappuccino` Biblioteca `12 -> 11`.
  - Cajero de otra cafetería (`Patio Norte`) rechazado con `404` en `/listo`.
  - Cajero asignado (`Central`) marcó `listo_para_retiro` con replay idempotente (`200`), cliente obtuvo QR opaco (`GET /v1/orders/{id}/qr` -> `200`), cajero validó QR (`200`), entregó (`entregado`), reintento con misma clave devolvió `Idempotency-Replayed: true`, segunda clave distinta bloqueada con `409`, y descarga de boleta PDF devolvió `10.580` bytes (`%PDF-`).
  - Confirmado en navegador (`/compras/b74475b8-16ae-45fd-9fac-1945505e6732`): `Cafetería Central` en estado **`entregado`** (`01-12-2026, 1:49 a. m.`), `Cafetería Biblioteca` en estado **`pagado`** y botón `Descargar comprobante PDF` habilitado.
- *Nota sobre escenarios de rechazo y pendiente:* durante esta corrida final en Checkout Pro las 3 tarjetas/sesiones ingresadas terminaron aprobadas por Mercado Pago; el comportamiento ante rechazo y pendiente queda cubierto en las pruebas automatizadas de `payment-service` (`PagosIntegrationTests` / `OrderPaymentFlow`), mientras **D5** (`MERCADOPAGO_WEBHOOK_SECRET`) queda pendiente de sincronización operativa en Kubero si se requiere webhook inmediato `202` además de la conciliación periódica.

---

## 4. Defectos reproducibles encontrados y estado

| # | Severidad | Componente | Síntoma y causa raíz | Estado |
|---|---|---|---|---|
| **D1** | **BLOCKER** | `backend/payment-service` | En `PAYMENT_CHECKOUT_MODE=test-user`, Mercado Pago devuelve `live_mode=true` en los pagos reales de cuenta vendedora de prueba; `ConciliacionPagos.discrepancias` rechazaba cualquier `live_mode != false` con `entorno_discrepante`, bloqueando la acreditación de pagos reales en Sandbox. | **Corregido (PR `#269`) y verificado en vivo en Kubero** tras redespliegue (`aprobado` / `pagado`). |
| **D2** | **HIGH** | `backend/catalog-service` | `GET /v1/catalog/admin/productos` sin parámetro `q` devolvía `HTTP 500` en PostgreSQL por parámetro `:q` sin tipo en JPQL (`ProductRepository.findAdmin`). Rompía la pestaña `Productos` en `/superadmin/catalogo`. | **Corregido (PR `#269`) y verificado en vivo en Kubero** (`HTTP 200`, 17 productos en UI). |
| **D3** | **HIGH** | `backend/catalog-service` | `EditarOfertaRequest` exigía `@Min(1)` en `version`, rechazando con `400` la edición de precio de cualquier oferta sembrada intacta (`V3__add_offer_version.sql` usa `DEFAULT 0`). Además `StaffCafeteriaAuthorizationTests` compartía H2 `dev-catalog-seed` con `DevCatalogSeedIntegrationTests`. | **Corregido y mergeado en `main` (PR `#269`)**. |
| **D4** | **HIGH** | Infra Kubero (`auth-service`) | `POST /v1/auth/admin/personal` respondía `503 OPERACION_PENDIENTE` porque faltaba la variable `CATALOG_SERVICE_URL`. | **Resuelto en vivo en Kubero** (`CATALOG_SERVICE_URL=http://catalog-service-kuberoapp:80`); verificado `201 Created` y `403` cruzado. |
| **D5** | **HIGH** | Infra Kubero (`payment-service`) | 6 webhooks reales de Mercado Pago fueron rechazados por `RecepcionWebhook` con `hmac no coincide`. | **Pendiente operativa en Kubero:** sincronizar `MERCADOPAGO_WEBHOOK_SECRET` con la clave secreta actual en *Tus integraciones -> Webhooks* de Mercado Pago (mientras tanto la conciliación periódica acredita correctamente). |
| **D6** | **INFO** | Infra Kubero (CORS) | En la primera corrida (`23:54Z`), `OPTIONS /v1/compras` omitía `Idempotency-Key` en `Access-Control-Allow-Headers`. | **Resuelto en vivo en Kubero** (`00:01Z`, verificado por `curl`, Chrome y suite E2E post-despliegue `204`). |
| **D7** | **BLOCKER** | Infra Kubero (`order-service`) | `POST /v1/orders/{id}/listo` respondía `503 Service Unavailable` porque faltaba `ORDER_PICKUP_ENCRYPTION_KEY` (clave AES de 32 bytes en Base64 para `CredencialesRetiro`). | **Resuelto en vivo en Kubero** (`MISSING -> SET`, pod `web-6b7dbdf8b9-sghk7` `Listo`); flujo completo `listo -> QR -> entrega -> boleta PDF` verificado en vivo. |

---

## 5. Verificaciones ejecutadas

- `catalog-service` (PR `#269`): `mvn -pl catalog-service -am clean verify` -> **BUILD SUCCESS** (`common-errors`: 23/23, `common-security`: 24/24, `catalog-service`: 197 ejecutadas, 0 fallos, 0 errores, 1 omitida correspondiente a `CatalogOutboxRabbitIntegrationTests`).
- `payment-service` (PR `#269`): `mvn -pl payment-service -am clean verify` -> **BUILD SUCCESS** (`payment-service`: 146 ejecutadas, 0 fallos, 0 errores, 5 omitidas; incluye `PaymentPropertiesTests.acceptsLiveModeDependsOnCheckoutMode` y `PagosIntegrationTests.testUserModeAcceptsLiveModeTruePaymentsFromMercadoPago`).
- `web`: `cd web && npm test -- --run` -> **40 archivos / 308 pruebas en verde** en re-ejecución inmediata (en la primera corrida paralela falló por timing `PickupCode.test.tsx:66` con `vi.advanceTimersByTime` y pasó limpiamente en el reintento).
- `scripts/e2e_web_acceptance_four_roles.py` (post-despliegue en Kubero HTTPS):
  - `python3 -m py_compile scripts/e2e_web_acceptance_four_roles.py`: OK.
  - Corrida general: `PASS=16, DEFECT=0, FAIL=1` (`KeyError 'id'` del propio script al leer `usuarioId` tras recibir `201`), seguida de la corrección del script y re-ejecución verde de `verify_admin_cafeteria_flow` (**3/3 `PASS`, `0` fallos**, **17/17 checks cubiertos sin defectos activos**).
  - `--verify-sandbox` final tras configurar `ORDER_PICKUP_ENCRYPTION_KEY`: **`PASS=1, DEFECT=0, FAIL=0`** con cumplimiento completo de `b13ed720-f160-4772-b0bd-1a13273fee95` (`entregado`, replay idempotente, `409` en reintento duplicado y boleta PDF de `10.580` bytes).

## 6. Despliegue en Kubero y re-ejecución final

El workflow [.github/workflows/backend-cd.yml](../.github/workflows/backend-cd.yml) dispara al hacer merge/push en `main` bajo `backend/**`: compila y publica `ghcr.io/<owner>/cloudcoffee-<service>:latest` y reinicia los despliegues mediante `GET https://kubero.inf.uct.cl/api/apps/cloudcoffee/production/<service>/restart`. Por ello los cambios locales de esta rama requieren push/merge a `main` antes de poder verlos activos en Kubero.

Una vez mergeada esta rama, ejecutado `Backend CD` y sincronizado `MERCADOPAGO_WEBHOOK_SECRET` en Kubero (`payment-service`):

```bash
# 1. Suite de los 4 roles + preparación de 3 escenarios Checkout Pro Sandbox
python3 scripts/e2e_web_acceptance_four_roles.py \
  --base-url https://api-cloudcoffee.inf.uct.cl \
  --web-url https://cloudcoffee.inf.uct.cl \
  --report-json /tmp/int2_63_api.json \
  --prepare-sandbox /tmp/int2_63_sandbox.json

# 2. Completar los 3 enlaces initPoint en Checkout Pro Sandbox (APRO, OTHE, CONT)

# 3. Verificar resultados finales, no-duplicación, QR, entrega por cajero y boleta PDF
python3 scripts/e2e_web_acceptance_four_roles.py \
  --base-url https://api-cloudcoffee.inf.uct.cl \
  --web-url https://cloudcoffee.inf.uct.cl \
  --verify-sandbox /tmp/int2_63_sandbox.json \
  --report-json /tmp/int2_63_sandbox_verify.json
```
