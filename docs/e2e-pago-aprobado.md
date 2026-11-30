# Prueba E2E: Compra Multi-Cafetería con Pago Simulado Aprobado y Retiro (INT2-82)

Esta guía documenta la prueba integrada de extremo a extremo definida en [scripts/e2e_approved_purchase.py](../scripts/e2e_approved_purchase.py) para validar el flujo completo de compra aprobada sobre los servicios reales de CloudCoffee.

## Flujo validado

1. **Autenticación real vía API Gateway**: obtención de JWT para dos clientes (`comprador@cloudcoffee.dev` y `comprador.b@cloudcoffee.dev`) y dos cajeros de cafeterías distintas (`cajero.central@cloudcoffee.dev` y `cajero.biblioteca@cloudcoffee.dev`).
2. **Consulta de catálogo y compra multi-cafetería**:
   - Consulta ofertas reales en Catalog Service (`Campus San Francisco`: Cafetería Central y Cafetería Biblioteca).
   - Crea una compra con ítems de ambas cafeterías sin enviar precios desde el cliente (`POST /v1/compras` con `Idempotency-Key` y `X-Trace-Id`).
   - Verifica monto total y subtotales calculados por el servidor, estado inicial, reservas `RESERVED` en `catalog-db` y descuento exacto de stock.
   - Si alguna orden queda en `revision_requerida`, resuelve la revisión mediante `POST /v1/compras/{id}/confirmar` con el propietario autorizado.
   - Valida replay idempotente (`Idempotency-Replayed: true`), rechazo por conflicto de payload (`409`/`422`), rechazo de lectura ajena (`404`), token inválido (`401`) y bloqueo de preparación antes del pago (`409`).
3. **Pago simulado aprobado y confirmación de stock**:
   - Solicita `POST /v1/compras/{id}/pago` con `{"escenario":"aprobar"}`.
   - Verifica estado `aprobado`, proveedor `simulado`, `simulado=true`, monto y moneda `CLP`.
   - Comprueba idempotencia (replay `201` sin segundo pago, conflicto al cambiar escenario y `409` con nueva clave).
   - Verifica transición de compra y órdenes a `pagado`, confirmación de reservas a `CONFIRMED` en `catalog-db` sin doble descuento y eventos publicados en `order_outbox` (`order.compra.creada.v1`, `order.pago.resultado.v1` inicial `pendiente` + único `aprobado`, `order.compra.estado-cambiado.v1`).
4. **Preparación por cafetería, QR y entrega única**:
   - Verifica que el QR no esté disponible antes de `listo_para_retiro` (`409`).
   - Prepara y entrega independientemente la orden de Cafetería Central y luego la de Cafetería Biblioteca, validando aislamiento estricto entre cajeros (`403`/`404`) y roles (`403`), avance parcial de la compra, códigos QR opacos con `expiraAt`, validación previa (`POST /v1/orders/validar-retiro`) y entrega única (`POST /v1/orders/{id}/entregar`).
   - Verifica que repetir la entrega con la misma clave reproduce `200` (`Idempotency-Replayed: true`), mientras que usar otra clave o revalidar el QR entregado devuelve `409`.
   - Comprueba auditoría en `orden_retiros`, stock final invariable tras la entrega y eventos finales publicados sin duplicados.

## Servicios requeridos

- `api-gateway`
- `auth-service` + `auth-db` (PostgreSQL)
- `catalog-service` + `catalog-db` (PostgreSQL)
- `order-service` + `order-db` (PostgreSQL)
- `notification-service` + `notification-db` (PostgreSQL)
- `rabbitmq`

## Fixtures utilizados (INT2-57)

Reutiliza los datos deterministas de desarrollo (`SPRING_PROFILES_ACTIVE=docker,dev`):

- **Campus**: `Campus San Francisco` (`11111111-1111-4111-8111-111111111111`).
- **Cafeterías**: `Cafetería Central` (`44444444-4444-4444-8444-444444444444`) y `Cafetería Biblioteca` (`44444444-4444-4444-8444-444444444445`).
- **Ofertas**: Café americano en Central (`55555555-5555-4555-8555-555555555501`) y Biblioteca (`55555555-5555-4555-8555-555555555508`).
- **Cuentas**: `comprador@cloudcoffee.dev`, `comprador.b@cloudcoffee.dev`, `cajero.central@cloudcoffee.dev` y `cajero.biblioteca@cloudcoffee.dev`.

## Ejecución local y con Docker

Desde bases limpias con Docker Compose:

```bash
./scripts/setup-dev-environment.sh
docker compose down -v
docker compose up --build -d api-gateway auth-service catalog-service order-service notification-service
python3 scripts/e2e_approved_purchase.py
```

Si el entorno Compose ya está levantado (por ejemplo tras `./scripts/smoke-compose.sh`):

```bash
python3 scripts/e2e_approved_purchase.py
```

Para ejecutarlo solo contra API Gateway sin inspeccionar PostgreSQL vía `docker compose exec`:

```bash
python3 scripts/e2e_approved_purchase.py --no-compose-db --base-url http://127.0.0.1:18080
```

## Variables de entorno

| Variable | Uso | Valor por defecto |
|---|---|---|
| `E2E_BASE_URL` | URL pública de API Gateway | `http://127.0.0.1:${API_GATEWAY_PORT:-18080}` |
| `E2E_SEED_PASSWORD` | Contraseña de cuentas dev para pruebas | `CafeDemo123!` |
| `ORDER_PAYMENT_PROVIDER` | Simulador de pagos en `order-service` | `simulado` |
| `PAYMENT_PROVIDER` | Desactiva proveedor externo en aceptación final | `disabled` |
| `ORDER_PICKUP_ENCRYPTION_KEY` | Llave AES-256 Base64 (32 bytes) para cifrado de QR en `order-service` | Generada por `openssl rand -base64 32` en `.env` |
| `RATE_LIMIT_LOGIN_CAPACITY` | Capacidad del bucket de login en Gateway (recomendado `50` en CI) | `5` |

## Resultado esperado y tiempo aproximado

- **Resultado**: salida con código `0` y resumen de etapas `Etapa 1`, `Etapa 2`, `Etapa 3` y `Flujo E2E completo ... OK`.
- **Tiempo aproximado**: ~5–12 segundos contra el stack ya saludable (~2–3 minutos en CI incluyendo build de imágenes y arranque).

## Diagnóstico de fallos

- **HTTP `429` en `/v1/auth/login`**: el bucket por defecto (`5/min`) se agotó por ejecuciones seguidas; el script espera el `Retry-After` automáticamente o puedes aumentar `RATE_LIMIT_LOGIN_CAPACITY=50` en `.env`.
- **Timeout esperando `order_outbox` o `stock_reservation = CONFIRMED`**: revisa `docker compose logs --tail=100 order-service catalog-service rabbitmq`.
- **Stock insuficiente en ofertas seed**: reinicia desde bases limpias con `docker compose down -v`.

## Diferencia entre pago simulado y proveedor externo

Con `ORDER_PAYMENT_PROVIDER=simulado` y `PAYMENT_PROVIDER=disabled`, `order-service` resuelve el escenario (`aprobar`/`rechazar`/`pendiente`) de forma determinista mediante `POST /v1/compras/{id}/pago` sin contactar a Mercado Pago, generar `initPoint`, usar credenciales externas ni recibir webhooks de terceros. Un proveedor externo (`mercadopago_sandbox`) delega la creación de preferencias y la recepción de webhooks al servicio `payment-service`.
