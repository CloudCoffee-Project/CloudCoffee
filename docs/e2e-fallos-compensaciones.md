# Pruebas de Fallos, Compensaciones y Recuperación (INT2-83)

Esta guía documenta las pruebas integradas de caminos de error, compensaciones y recuperación durable de CloudCoffee:

- **Suite E2E sobre Docker Compose**: [scripts/e2e_failure_compensations.py](../scripts/e2e_failure_compensations.py)
- **Caídas Order ↔ Catalog y recuperación durable**: [CompensacionFallosIntegrationTests.java](../backend/order-service/src/test/java/cl/cloudcoffee/order_service/service/CompensacionFallosIntegrationTests.java)
- **Vencimiento exacto de reservas por `Clock`**: [StockReservationIntegrationTests.java](../backend/catalog-service/src/test/java/cl/cloudcoffee/catalog_service/service/StockReservationIntegrationTests.java)

## Escenarios cubiertos

1. **Pago simulado rechazado (`rechazar`)**:
   - Crea compra multi-cafetería (`Cappuccino` en Cafetería Central y Cafetería Biblioteca), solicita `{"escenario":"rechazar"}`, verifica transición de compra y órdenes a `cancelado` (`montoTotal=0`), liberación de reservas a `RELEASED` y restauración exacta del stock.
   - Valida replay idempotente (`Idempotency-Replayed: true`), rechazo de aprobación posterior (`409`), ausencia de doble liberación y único evento final `order.pago.resultado.v1` (`rechazado`) en `order_outbox`.
2. **Pago simulado pendiente (`pendiente`)**:
   - Verifica que `{"escenario":"pendiente"}` no confirma definitivamente el stock (`CONFIRMED == 0`), bloquea preparación (`/listo` -> `409`), QR (`/qr` -> `409`) y cancelación manual (`409`), permite reconsultar `GET /v1/compras/{id}/pago`, respeta replay idempotente y rechaza un segundo pago (`409`).
3. **Cancelación parcial, concurrente y seguridad**:
   - Valida cancelación parcial de una orden (`POST /v1/orders/{id}/cancelar`) manteniendo la otra cafetería en `pendiente_pago`.
   - Ejecuta 4 cancelaciones concurrentes sobre la compra restante (`ThreadPoolExecutor`) comprobando exactamente 1 éxito (`200`), devolución única de stock, bloqueo posterior de pago/preparación/QR (`409`) y rechazo a otros clientes (`404`) o cajeros (`403`).
4. **Caída real de RabbitMQ y recuperación de outbox**:
   - Pausa el contenedor `rabbitmq` (`docker compose pause rabbitmq`), ejecuta creación + pago rechazado comprobando persistencia local en `order_outbox` con `publicado=FALSE`, reinicia `order-service`, restaura RabbitMQ (`unpause`) y verifica la publicación con los mismos `event_id` sin duplicados.
5. **Vencimiento exacto por reloj (`Clock`) y caídas entre Order y Catalog**:
   - `StockReservationIntegrationTests.exactExpirationBoundaryAndRestartDoNotDoubleReleaseStock` valida `expires_at - 1ms` (`RESERVED`), límite exacto `expires_at` (`EXPIRED`) y reejecución tras recrear el scheduler sin doble liberación.
   - `CompensacionFallosIntegrationTests` simula caídas de Catalog antes de cotizar, después de cotizar durante la reserva, durante compensación (`liberar`) y entre el pago aprobado y la confirmación de reserva, verificando `503`, diario durable en `creacion_compras` y recuperación sin doble descuento con la misma `Idempotency-Key`.

## Ejecución local

Contra el entorno Docker Compose levantado (`./scripts/smoke-compose.sh` o `docker compose up --build -d`):

```bash
python3 scripts/e2e_failure_compensations.py
```

Pruebas Java de reloj y caídas Order ↔ Catalog:

```bash
cd backend
./order-service/mvnw -f pom.xml -pl catalog-service,order-service -am test \
  -Dtest='StockReservationIntegrationTests,CompensacionFallosIntegrationTests' \
  -Dsurefire.failIfNoSpecifiedTests=false
```

## Integración en CI

El job `e2e_approved_purchase` de [.github/workflows/backend-ci.yml](../.github/workflows/backend-ci.yml) ejecuta `scripts/e2e_failure_compensations.py` inmediatamente después de `scripts/e2e_approved_purchase.py` sobre los servicios saludables de Docker Compose, recolecta logs en caso de fallo y limpia volúmenes con `docker compose down -v --remove-orphans`.
