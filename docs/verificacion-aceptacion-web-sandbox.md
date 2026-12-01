# Verificación de Aceptación Web de Cuatro Roles y Mercado Pago Sandbox (INT2-63 / INT2-61)

Fecha de ejecución: `2026-11-30` / `2026-12-01` (UTC `2026-11-30T23:54Z` – `2026-12-01T03:43Z`)  
Rama base: `main` (`96230b1`) · Rama de trabajo: `davidfernandez2024/int2-63-verificar-aceptacion-web-sandbox`

## 1. Entorno, versiones y servicios evaluados

- **Frontend Web HTTPS (Kubero):** `https://cloudcoffee.inf.uct.cl`
- **API Gateway HTTPS (Kubero):** `https://api-cloudcoffee.inf.uct.cl` (`GET /actuator/health` -> `UP`, `GET /actuator/info` -> `api-gateway`)
- **Pipeline Kubero (`cloudcoffee`, fase `production`):**
  - `api-gateway`
  - `auth-service` (puerto interno `8081`)
  - `catalog-service` (puerto interno `8082`)
  - `order-service` (puerto interno `8083`, `ORDER_PAYMENT_PROVIDER=mercadopago_sandbox`, `PAYMENT_SERVICE_URL=http://payment-service-kuberoapp:80`)
  - `notification-service` (`GET /v1/notifications/ws/info` -> HTTP `200`, SockJS/WebSocket activo)
  - `payment-service` (puerto interno `8085`, `PAYMENT_PROVIDER=mercadopago_sandbox`, `PAYMENT_CHECKOUT_MODE=test-user`, `PAYMENT_WEBHOOK_PUBLIC_URL=https://api-cloudcoffee.inf.uct.cl/v1/payments/webhooks/mercadopago`, `PAYMENT_WEB_RETURN_URL=https://cloudcoffee.inf.uct.cl/pago/retorno`)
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
| Listado maestro de productos sin filtro `q` (`/superadmin/catalogo`) | **DEFECT -> CORREGIDO EN CÓDIGO** | En Kubero (pre-despliegue del fix), `GET /v1/catalog/admin/productos?page=0&size=20` sin `q` devolvió `HTTP 500` (con `?q=Ca` devolvió `200`), mostrando error en la pestaña `Productos`. Corregido en esta rama (`ProductRepository.findAdmin` + `CatalogAdministrationService`). |

---

## 3. Ejecución real de INT2-61 contra Mercado Pago Checkout Pro Sandbox

Se generaron y ejecutaron **3 compras reales** en Mercado Pago Checkout Pro Sandbox (Chile, cuenta compradora de prueba y tarjetas de prueba `APRO`, `OTHE`, `CONT`) contra `https://api-cloudcoffee.inf.uct.cl` y `https://cloudcoffee.inf.uct.cl`:

| Escenario | `compraId` | Monto | `paymentId` / Preferencia MP | Replay / 2da clave | Retorno HTTPS | Resultado en Kubero (pre-fix `payment-service`) |
|---|---|---|---|---|---|---|
| **1. Aprobado** (multi-cafetería Biblioteca + Central) | `64cfe3e1-5ed0-42db-8e67-c782e770ba47` | `$3.900 CLP` | `6eda1234-1af1-4939-8f6c-8fbe7c536f17` (`3891577246-0ed15dc0-...`) | Replay `true` / 2da clave `409` | `200` (`/pago/retorno`) | `requiere_conciliacion` (`motivo: entorno_discrepante`, `version: 3`) |
| **2. Rechazado** (Central) | `ab694cee-5adf-49b9-9eba-feae74583d00` | `$1.500 CLP` | `5bc26af0-3eeb-471d-9f4b-900214807118` (`3891577246-66af4219-...`) | Replay `true` / 2da clave `409` | `200` (`/pago/retorno`) | `requiere_conciliacion` (`motivo: entorno_discrepante`, `version: 3`) |
| **3. Pendiente** (Central) | `c40555b5-86eb-44bf-b89c-e84edaa064b7` | `$1.500 CLP` | `f739655a-b166-460c-9fcd-96ea6a90e2df` (`3891577246-2f5c332b-...`) | Replay `true` / 2da clave `409` | `200` (`/pago/retorno`) | `requiere_conciliacion` (`motivo: entorno_discrepante`, `version: 3`) |

### Trazabilidad observada en logs reales de Kubero (`00:30`–`00:35 -03:00`)
1. **Creación de preferencias:** `payment-service` creó las 3 preferencias en Mercado Pago (`PreferenciaService`) y devolvió `initPoint` válido con `simulado: false`, `proveedor: mercadopago_sandbox`.
2. **Notificaciones Webhook:** Mercado Pago envió 6 notificaciones reales entre `00:34:05` y `00:34:37`, pero `RecepcionWebhook` las rechazó con `hmac no coincide` (secreto `MERCADOPAGO_WEBHOOK_SECRET` en Kubero desalineado respecto al panel de Mercado Pago).
3. **Conciliación periódica + RabbitMQ:** Entre `00:34:55` y `00:35:01`, `ConciliacionPagos` consultó los 3 pagos reales al proveedor, los transicionó a `REQUIRES_RECONCILIATION (entorno_discrepante)` (versión 3), publicó los 3 eventos `payment.pago.resultado.v1` a `rabbitmq-host-rabbitmq:5672` y `order-service` (`ResultadosPaymentConsumer`) los aplicó (`APLICADO`) sin pérdida de mensajes ni duplicación.
4. **Causa raíz de `entorno_discrepante`:** En `PAYMENT_CHECKOUT_MODE=test-user` (vendedor de prueba con credencial `APP_USR-...`), Mercado Pago informa `live_mode: true` en `/v1/payments/{id}`, pero `ConciliacionPagos.discrepancias` exigía incondicionalmente `live_mode == false`. Al quedar la compra en `pendiente_pago` + `requiere_conciliacion`, no se liberó ni confirmó la transición a `pagado` para el flujo posterior de QR/entrega en vivo hasta desplegar el fix de `payment-service`.

---

## 4. Defectos reproducibles encontrados y estado

| # | Severidad | Componente | Síntoma y causa raíz | Estado |
|---|---|---|---|---|
| **D1** | **BLOCKER** | `backend/payment-service` | En `PAYMENT_CHECKOUT_MODE=test-user`, Mercado Pago devuelve `live_mode=true` en los pagos reales de cuenta vendedora de prueba; `ConciliacionPagos.discrepancias` rechazaba cualquier `live_mode != false` con `entorno_discrepante`, bloqueando la acreditación de pagos reales en Sandbox. | **Corregido en esta rama** (`PaymentProperties.acceptsLiveMode`, `ConciliacionPagos`, `PagosIntegrationTests`); **pendiente redespliegue en Kubero**. |
| **D2** | **HIGH** | `backend/catalog-service` | `GET /v1/catalog/admin/productos` sin parámetro `q` devolvía `HTTP 500` en PostgreSQL por parámetro `:q` sin tipo en JPQL (`ProductRepository.findAdmin`). Rompía la pestaña `Productos` en `/superadmin/catalogo`. | **Corregido en esta rama** (`ProductRepository`, `CatalogAdministrationService`, `CatalogAdministrationIntegrationTests`); **pendiente redespliegue en Kubero**. |
| **D3** | **HIGH** | `backend/catalog-service` | `EditarOfertaRequest` exigía `@Min(1)` en `version`, rechazando con `400` la edición de precio de cualquier oferta sembrada intacta (`V3__add_offer_version.sql` usa `DEFAULT 0`). Además `StaffCafeteriaAuthorizationTests` compartía H2 `dev-catalog-seed` con `DevCatalogSeedIntegrationTests`. | **Corregido en esta rama** (`EditarOfertaRequest`, `administracion.openapi.json`, `StaffCafeteriaAuthorizationTests`). |
| **D4** | **HIGH** | Infra Kubero (`auth-service`) | `POST /v1/auth/admin/personal` respondía `503 OPERACION_PENDIENTE` porque faltaba la variable `CATALOG_SERVICE_URL`. | **Resuelto en vivo en Kubero** (`CATALOG_SERVICE_URL=http://catalog-service-kuberoapp:80`); verificado `201 Created` y `403` cruzado. |
| **D5** | **HIGH** | Infra Kubero (`payment-service`) | 6 webhooks reales de Mercado Pago fueron rechazados por `RecepcionWebhook` con `hmac no coincide`. | **Pendiente operativa en Kubero:** sincronizar `MERCADOPAGO_WEBHOOK_SECRET` con la clave secreta actual en *Tus integraciones -> Webhooks* de Mercado Pago. |
| **D6** | **INFO** | Infra Kubero (CORS) | En la primera corrida (`23:54Z`), `OPTIONS /v1/compras` omitía `Idempotency-Key` en `Access-Control-Allow-Headers`. | **Resuelto en vivo en Kubero** (`00:01Z`, verificado por `curl` y Chrome `POST /v1/compras` `201`). |

---

## 5. Verificaciones ejecutadas en esta rama

- `catalog-service`: `mvn -pl catalog-service -am clean verify` -> **BUILD SUCCESS** (`common-errors`: 23/23, `common-security`: 24/24, `catalog-service`: 197 ejecutadas, 0 fallos, 0 errores, 1 omitida correspondiente a `CatalogOutboxRabbitIntegrationTests`).
- `payment-service`: `mvn -pl payment-service -am clean verify` -> **BUILD SUCCESS** (`payment-service`: 146 ejecutadas, 0 fallos, 0 errores, 5 omitidas; incluye `PaymentPropertiesTests.acceptsLiveModeDependsOnCheckoutMode` y `PagosIntegrationTests.testUserModeAcceptsLiveModeTruePaymentsFromMercadoPago`).
- `web`: `cd web && npm test -- --run` -> **40 archivos / 308 pruebas en verde** en re-ejecución inmediata (en la primera corrida paralela falló por timing `PickupCode.test.tsx:66` con `vi.advanceTimersByTime` y pasó limpiamente en el reintento).
- `scripts/e2e_web_acceptance_four_roles.py`: `python3 -m py_compile` OK y ejecución real contra Kubero HTTPS (`PASS=13`, `FAIL=0` + preparación y verificación real de 3 escenarios Mercado Pago Sandbox).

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
