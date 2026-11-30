# Colección reproducible de APIs finales (Postman / Newman)

Esta colección permite validar los contratos públicos finales de **CloudCoffee** (Sprint 3) a través de API Gateway (`http://localhost:18080`) y los controles de acceso de las rutas internas (`/internal/servicios/**`), sin construir solicitudes manualmente y sin versionar secretos.

> Alcance de pago: el flujo final del proyecto utiliza el **pago simulado en `order-service`** (`ORDER_PAYMENT_PROVIDER=simulado`, `PAYMENT_PROVIDER=disabled`), por lo que no requiere credenciales ni webhooks de Mercado Pago.

---

## 1. Requisitos previos

- **Docker Engine** y **Docker Compose v2** (`docker compose version`)
- **OpenSSL** y **curl**
- **Postman** (v11+) para ejecución interactiva, o **Node.js + npm / Newman** (`npx newman`) para ejecución por CLI.

---

## 2. Iniciar Docker Compose

Desde la raíz del repositorio:

```bash
./scripts/setup-dev-environment.sh
docker compose up --build -d
docker compose ps
```

Puedes verificar que todos los servicios estén saludables con:

```bash
./scripts/smoke-compose.sh --check-only
```

---

## 3. Cargar fixtures / seeds existentes

Al usar el perfil `dev` en `.env` (por ejemplo `AUTH_SPRING_PROFILES=docker,dev`, `CATALOG_SPRING_PROFILES=docker,dev`, `ORDER_SPRING_PROFILES=docker,dev` en `.env.example`), Flyway carga automáticamente los seeds idempotentes:

- **Auth** (`R__seed_usuarios_desarrollo.sql`): cuentas `comprador@cloudcoffee.dev` (`CLIENTE`), `cajero.central@cloudcoffee.dev`, `admin.central@cloudcoffee.dev`, `cajero.patio@cloudcoffee.dev`, `admin.patio@cloudcoffee.dev`, `cajero.sinasignar@cloudcoffee.dev` y `superadmin@cloudcoffee.dev`.
- **Catalog** (`R__seed_catalogo_desarrollo.sql`): campus San Francisco y San Juan Pablo II, cafeterías `OPEN`, `CLOSED` y `MAINTENANCE`, categorías, productos y ofertas con stock variado.
- **Order** (`R__seed_compras_desarrollo.sql`): compras históricas de prueba (incluyendo una compra ajena para pruebas de aislamiento).

Para restaurar el inventario y datos iniciales desde cero:

```bash
docker compose down -v
docker compose up -d
```

---

## 4. Importar o abrir la colección

En Postman:

1. **Import** → seleccionar:
   - [CloudCoffee.postman_collection.json](CloudCoffee.postman_collection.json)
   - [CloudCoffee.postman_environment.json](CloudCoffee.postman_environment.json)
2. Seleccionar el environment **CloudCoffee local** en la esquina superior derecha.

---

## 5. Archivo de entorno de ejemplo

El archivo versionado [CloudCoffee.postman_environment.json](CloudCoffee.postman_environment.json) contiene únicamente URLs locales, correos de prueba y UUIDs fijos del seed `dev`. **Todas las contraseñas, tokens JWT, tokens de verificación e `internalServiceToken` están vacíos (`""`)**.

> **Importante:** nunca exportes ni hagas commit del environment después de ejecutar la colección, ya que contendrá tokens JWT reales de tu sesión local.

---

## 6. Variables que debe configurar el desarrollador

Antes de ejecutar la colección, configura localmente en el environment activo:

| Variable | Uso | Valor recomendado en local |
| --- | --- | --- |
| `baseUrl` | URL pública del API Gateway | `http://localhost:18080` |
| `seedPassword` | Contraseña de las cuentas del seed `dev` | Consultar `R__seed_usuarios_desarrollo.sql` (p. ej. la definida para desarrollo local) |
| `internalServiceToken` *(opcional)* | Probar el request positivo interno en carpeta `10` | Mismo valor que `INTERNAL_SERVICE_TOKEN` en tu `.env` local (si se deja vacío, ese request se omite automáticamente) |

> **Nota sobre `.env` local:** para ejecutar el flujo de retiro (carpeta `5`), asegúrate de que `ORDER_PICKUP_ENCRYPTION_KEY` en tu `.env` tenga una clave AES de 32 bytes en Base64 (p. ej. generada con `openssl rand -base64 32`). Si ejecutas Newman múltiples veces seguidas dentro de 1 minuto, API Gateway aplica rate-limit por defecto (5 logins/min); puedes reiniciar `api-gateway` (`docker compose restart api-gateway`) o aumentar `RATE_LIMIT_LOGIN_CAPACITY` en `.env` local.

Las variables de tokens (`clienteAccessToken`, `cajeroAccessToken`, `adminCafeteriaAccessToken`, `superAdminAccessToken`, etc.), identificadores (`compraId`, `ordenId`, `qrCodigo`, `seguimientoId`) y claves idempotentes (`compraIdempotencyKey`, `pagoIdempotencyKey`, `entregaIdempotencyKey`, `ajusteStockIdempotencyKey`) se capturan y rotan automáticamente durante la ejecución.

---

## 7. Orden recomendado de ejecución

Ejecutar la colección completa en orden secuencial (**0 → 10**):

0. **Entorno y Salud**: verifica `/actuator/health` del Gateway.
1. **Autenticación y Perfil**: registro nuevo, reenvío, login del cliente seed, perfil, cambio/recuperación de contraseña (negativos) y refresh.
2. **Catálogo Público**: campus, categorías, búsqueda paginada, detalle, comparación de ofertas y casos `400`/`404`.
3. **Compra y Revisión**: validación de `Idempotency-Key` (ausente, replay, conflicto), cafetería cerrada, compra multi-cafetería, cancelación y compra en revisión por falta de stock.
4. **Pago Simulado (Order)**: escenarios `aprobar`, `rechazar` y `pendiente`, replay e intentos duplicados (`409 PAGO_YA_INICIADO`).
5. **Preparación, QR y Entrega**: login de cajeros, listado, marcar lista, obtener QR, validar QR, entrega única con replay (`Idempotency-Replayed: true`) y `409 QR_UTILIZADO`.
6. **Comprobantes (Boleta PDF)**: descarga `%PDF-` y rechazos por rol (`403`), orden ajena (`404`) y estado incompatible (`409`).
7. **Pedidos No Retirados (INT2-127)**: listado `no_retirado_pendiente_revision`, validaciones de estado/cantidad/rol/cafetería ajena, y resolución mixta `REINGRESAR`/`DESCARTAR` cuando exista una orden vencida (`noRetiradoOrdenId`).
8. **Notificaciones y Seguimientos**: device tokens y seguimientos propios con aislamiento entre usuarios.
9. **Administración por Rol**: subcarpetas separadas para `Cliente`, `Cajero`, `Administrador de Cafetería` y `Superadministrador` con operaciones permitidas y denegadas (`403`).
10. **Endpoints Internos**: pruebas negativas (`401`/`403`) en rutas `/internal/servicios/**` directas a los microservicios.

---

## 8. Ejecutar la colección completa por CLI (Newman)

Con Docker Compose levantado y pasando tu contraseña local de desarrollo en `--env-var`:

```bash
npx --yes newman run docs/postman/CloudCoffee.postman_collection.json \
  -e docs/postman/CloudCoffee.postman_environment.json \
  --env-var "seedPassword=TU_PASSWORD_DE_SEED_LOCAL"
```

Para no dejar archivos temporales en el repositorio, evita guardar reportes dentro del árbol de trabajo o usa `/tmp/newman-report.json`.

---

## 9. Resultados esperados

- Todas las solicitudes deben pasar sus aserciones de código HTTP (`200`, `201`, `202`, `204` en positivos; `400`, `401`, `403`, `404`, `409` en negativos), `Content-Type` (`application/json`, `application/problem+json`, `application/pdf`) y campos mínimos.
- Los replays idempotentes verifican el encabezado `Idempotency-Replayed: true` y la no duplicación de recursos.
- El request positivo de la carpeta `7` (resolución de orden no retirada) y el request positivo de la carpeta `10` (cotización interna) se omiten automáticamente si no hay una orden con plazo vencido en BD o si `internalServiceToken` no fue configurado.

---

## 10. Dependencias locales vs. servicios externos

- **100% local (sin servicios externos):** Auth, Catálogo, Compra, Revisión, Pago simulado de Order, Preparación/QR/Entrega, Comprobante PDF, No Retirados, Seguimientos, Administración por rol y Endpoints internos.
- **Servicios locales de desarrollo (incluidos en Docker Compose):**
  - **Mailpit** (`http://localhost:8025`): recibe los correos de verificación de registro nuevo, invitación de personal y recuperación de contraseña.
  - **RabbitMQ / Zipkin**: mensajería outbox y trazas distribuidas.
- **No requeridos en el flujo final:** Mercado Pago sandbox externo ni credenciales FCM reales (desactivados por defecto en local).
