# Informe Final de Aceptación Backend — CloudCoffee (INT2-84)

**Resultado global de aceptación**: **ACEPTADO CON OBSERVACIONES**

Todo el alcance backend final (autenticación, aislamiento multi-cafetería, catálogo, compras multi-cafetería, pago simulado aprobado/rechazado/pendiente, preparación/QR/entrega única, revisión de no retirados, boletas PDF, notificaciones Mailpit/FCM/WebSocket, outbox RabbitMQ y recuperación durable) pasó al 100% sus suites Maven (`1536` pruebas ejecutadas, `0` fallos, `0` errores) y sus pruebas E2E sobre Docker Compose. La única falla observada corresponde a una plantilla estática en la colección Postman (`DEF-001`), sin impacto en los servicios backend.

---

## 1. Versión y entorno evaluado

| Parámetro | Valor observado |
|---|---|
| SHA de `main` evaluado | `ce3a53d455c09c7ccfac643f019a34124ab03ee9` |
| Rama de trabajo | `bdelafuenteh/int2-84-consolidar-aceptacion-backend-del` |
| Fecha y hora de ejecución | `2026-11-30T23:42:00-03:00` – `2026-11-30T23:56:40-03:00` |
| Sistema operativo | `Linux 6.17.0-40-generic x86_64` |
| Java / Maven Wrapper | OpenJDK `21.0.13.1` / Maven Wrapper `3.3.4` (Maven `3.9.16`) |
| Node / npm | `v18.19.1` / `9.2.0` |
| Docker | `29.1.3` |
| PostgreSQL / RabbitMQ | `postgres:16-alpine` (5 instancias) / `rabbitmq:3.13-management-alpine` |
| Mailpit / Zipkin | `axllent/mailpit:v1.32.0` / `openzipkin/zipkin:3.5` |
| Perfiles activos (Compose) | `SPRING_PROFILES_ACTIVE=docker,dev` |
| Configuración no secreta | `API_GATEWAY_PORT=18080`, `ORDER_PAYMENT_PROVIDER=simulado`, `PAYMENT_PROVIDER=disabled`, `RATE_LIMIT_LOGIN_CAPACITY=50` |
| Workflows CI relevantes | `.github/workflows/backend-ci.yml` (`verify`, `postgres`, `rabbitmq`, `e2e_approved_purchase`, `docker`) |

---

## 2. Estado de dependencias (todas integradas en `main`)

`INT2-117`, `INT2-115`, `INT2-129`, `INT2-128`, `INT2-104`, `INT2-103`, `INT2-100`, `INT2-87`, `INT2-99`, `INT2-56`, `INT2-83`, `INT2-59` e `INT2-82` se encuentran integradas en `main` (`ce3a53d`). **Bloqueos pendientes: 0.**

---

## 3. Suites y validaciones ejecutadas

### 3.1 Suites Maven (`./auth-service/mvnw --batch-mode --no-transfer-progress test`)

| Módulo | Ejecutadas | Aprobadas | Fallidas | Omitidas | Tiempo | Log local (no versionado) |
|---|---|---|---|---|---|---|
| `common-errors` | 23 | 23 | 0 | 0 | `4.882 s` | `backend/target/acceptance/maven-all.log` |
| `common-security` | 24 | 24 | 0 | 0 | `1.475 s` | `backend/target/acceptance/maven-all.log` |
| `api-gateway` | 169 | 169 | 0 | 0 | `16.773 s` | `backend/target/acceptance/maven-all.log` |
| `auth-service` | 327 | 327 | 0 | 1 | `42.794 s` | `backend/target/acceptance/maven-all.log` |
| `catalog-service` | 198 | 198 | 0 | 1 | `35.859 s` | `backend/target/acceptance/maven-all.log` |
| `order-service` | 407 | 407 | 0 | 2 | `01:01 min` | `backend/target/acceptance/maven-all.log` |
| `notification-service` | 244 | 244 | 0 | 17 | `27.540 s` | `backend/target/acceptance/maven-all.log` |
| `payment-service` | 144 | 144 | 0 | 5 | `15.010 s` | `backend/target/acceptance/maven-all.log` |
| **Total reactor** | **1536** | **1536** | **0** | **26** | **03:26 min** | `BUILD SUCCESS` |

*(Las 26 pruebas omitidas en ejecución H2 corresponden a pruebas condicionadas por variables de entorno como `RABBIT_INTEGRATION_TEST=true`, Mailpit externo o evidencia histórica sandbox, cubiertas en Compose y en el job `rabbitmq` de CI.)*

### 3.2 Entorno integrado Docker Compose, E2E y evidencias

| Validación | Resultado | Evidencia |
|---|---|---|
| `docker compose config --quiet` + `./scripts/smoke-compose.sh` | **PASS** | 15/15 contenedores `healthy`; HTTP 200 en Gateway, Catálogo y Web (`compose-ps.txt`) |
| `python3 scripts/e2e_approved_purchase.py` (INT2-82) | **PASS** | Compra multi-cafetería (`4300.0 CLP`), pago `aprobar`, reservas `CONFIRMED`, QR opaco y entrega única (`e2e-approved.log`) |
| `python3 scripts/e2e_failure_compensations.py` (INT2-83) | **PASS** | `rechazar`, `pendiente`, cancelación concurrente y pausa de RabbitMQ con reinicio de `order-service` (7 eventos recuperados, `e2e-failures.log`) |
| RabbitMQ colas y DLQ (`rabbitmqctl list_queues`) | **PASS** | 9 colas/DLQ declaradas, `0` mensajes pendientes, consumidores activos (`rabbitmq-queues.txt`) |
| Mailpit correos ficticios (`http://127.0.0.1:8025`) | **PASS** | 22 correos entregados a `comprador@cloudcoffee.dev` (`mailpit-messages.json`) |
| Boleta PDF (`GET /v1/orders/8888...8804/boleta`) | **PASS** | HTTP 200, firma `%PDF-`, 11 KB (`comprobante-aceptacion.pdf`) |
| Colección Postman/Newman (`INT2-37`) | **147/151 PASS** | 113 requests ejecutados; 4 aserciones fallidas en carpeta 7 (`DEF-001`) |

---

## 4. Trazabilidad, defectos y alcance no aplicable

- **Matriz completa**: [matriz-trazabilidad-backend.md](matriz-trazabilidad-backend.md)
- **Defectos registrados**: [registro-defectos.md](registro-defectos.md) (`DEF-001` en plantilla Postman carpeta 7; `DEF-002` rate-limit transitorio en Maven Central bajo CI paralelo).
- **Fuera de alcance (`NOT APPLICABLE`)**: Mercado Pago Sandbox real, `initPoint` externo y webhooks reales de terceros (`ORDER_PAYMENT_PROVIDER=simulado`, `PAYMENT_PROVIDER=disabled`).

---

## 5. Reproducción mediante comando único

```bash
./scripts/run-backend-acceptance.sh --ephemeral
```

Las evidencias y logs no versionados se generan en `backend/target/acceptance/`.
