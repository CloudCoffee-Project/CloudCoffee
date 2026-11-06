# Arranque limpio y recuperación del entorno local

Esta guía permite reproducir CloudCoffee desde un checkout nuevo y diagnosticar
fallos sin depender de archivos privados de otro integrante.

## 1. Requisitos y variables

Se necesita Docker Engine, Docker Compose v2, OpenSSL, `curl` y GNU `timeout`.

```bash
docker --version
docker compose version
openssl version
curl --version
timeout --version
```

El repositorio versiona `.env.example`, pero nunca `.env` ni `secrets/`. El script
de preparación crea esos archivos locales sin sobrescribir los existentes:

```bash
./scripts/setup-dev-environment.sh
```

Antes de arrancar, comprobar que existen:

```text
.env
secrets/jwt-private.pem
secrets/jwt-public.pem
```

Las variables se agrupan así (los valores mostrados en `.env.example` son solo
para desarrollo local):

| Grupo | Variables |
| --- | --- |
| RabbitMQ | `RABBITMQ_USER`, `RABBITMQ_PASSWORD` |
| PostgreSQL | nombres, usuarios, contraseñas y puertos de Auth, Catalog, Order, Payment y Notification |
| Servicios | puertos publicados de Auth, Catalog, Order, Payment y Notification |
| Acceso público | `API_GATEWAY_PORT`, `WEB_PORT`, `CORS_ALLOWED_ORIGINS` |
| Comunicación interna | `INTERNAL_SERVICE_TOKEN` |
| JWT | `JWT_PUBLIC_KEY_FILE`, `JWT_PRIVATE_KEY_FILE` |
| Flujo final de pago | `ORDER_PAYMENT_PROVIDER=simulado`, `PAYMENT_PROVIDER=disabled` |
| Correo | Mailpit por defecto o `SMTP_*`; `FRONTEND_URL` y `RESET_PASSWORD_URL` |
| Push opcional | `FCM_ENABLED` y una de `FCM_CREDENTIALS_FILE`/`FCM_CREDENTIALS_JSON` |
| Web | `WEB_APP_TITLE`; Compose construye `VITE_API_BASE_URL` con el puerto público del Gateway |
| Desarrollo | perfiles `docker,dev` y `TRACING_SAMPLING_PROBABILITY` |

La configuración final reproducible usa el simulador que ya vive en Order:

```dotenv
ORDER_PAYMENT_PROVIDER=simulado
PAYMENT_PROVIDER=disabled
```

Por tanto no necesita token, callback, `initPoint`, webhook ni credenciales de
Mercado Pago. Las variables `MERCADOPAGO_*` y de retorno deben permanecer vacías.

Todo valor `VITE_*` queda incorporado al JavaScript del navegador y se considera
público: nunca debe contener contraseñas, tokens ni credenciales Firebase. En otros
entornos deben usarse secretos y llaves propios, HTTPS en las URLs públicas y
perfiles sin `dev`.

## 2. Arranque desde un checkout limpio

```bash
git clone https://github.com/CloudCoffee-Project/CloudCoffee.git
cd CloudCoffee
./scripts/setup-dev-environment.sh
docker compose up --build -d
docker compose ps
```

Esperar hasta que los servicios necesarios aparezcan como `healthy`. Luego ejecutar
la comprobación HTTP reproducible:

```bash
./scripts/smoke-compose.sh --check-only
```

También puede construirse, arrancarse y verificarse todo en un solo paso:

```bash
./scripts/smoke-compose.sh
```

Accesos predeterminados:

| Componente | URL |
| --- | --- |
| Web | <http://localhost:3000> |
| API Gateway | <http://localhost:18080> |
| Mailpit | <http://localhost:8025> |
| RabbitMQ Management | <http://localhost:15672> |
| Zipkin | <http://localhost:9411> |

Los clientes deben usar Gateway y no los puertos internos de los microservicios.
Una verificación manual mínima es:

```bash
curl --fail http://localhost:18080/actuator/health
curl --fail http://localhost:18080/v1/catalog/campus
curl --fail http://localhost:3000/
```

## 3. Reinicio y recuperación segura

Aplicar la alternativa menos destructiva que resuelva el problema:

### Reiniciar un proceso

```bash
docker compose restart catalog-service
docker compose ps catalog-service
docker compose logs --tail=100 catalog-service
```

### Recrear un contenedor tras cambiar `.env`

```bash
docker compose up -d --force-recreate catalog-service
```

### Reconstruir después de cambiar código o dependencias

```bash
docker compose up --build -d catalog-service
```

Si cambió `web/package.json` o `web/package-lock.json`:

```bash
docker compose build web
docker compose run --rm --no-deps web npm ci
docker compose up -d web
```

### Detener conservando datos

```bash
docker compose down
docker compose up -d
```

### Recuperar una base de desarrollo incompatible

Primero revisar la migración que falla:

```bash
docker compose logs --tail=200 catalog-service
```

Solo cuando sea aceptable perder **todas** las bases, mensajes y correos locales:

```bash
docker compose down --volumes
docker compose up --build -d
```

`--volumes` es destructivo y no es necesario para cambios normales de código.
Nunca debe ejecutarse contra un entorno compartido.

### Fallos frecuentes

| Síntoma | Diagnóstico | Recuperación |
| --- | --- | --- |
| Puerto ocupado | `docker compose ps` y `ss -ltnp` | Cambiar el puerto publicado en `.env` y recrear el servicio |
| Variable vacía | `docker compose config` | Agregar únicamente la variable faltante desde `.env.example` |
| Servicio `unhealthy` | `docker compose logs --tail=200 SERVICIO` | Resolver la dependencia y recrear solo ese servicio |
| JWT no inicia | Revisar logs y archivos de `secrets/` | Ejecutar `setup-dev-environment.sh` sin reemplazar llaves válidas |
| Web sin dependencias | Logs de `web` | Reinstalar el volumen de npm con los comandos anteriores |
| Migración Flyway falla | Logs del microservicio y nombre de migración | Corregir la migración; reiniciar volúmenes solo si los datos son descartables |

### Migraciones sin borrar datos

Flyway valida y aplica las migraciones al iniciar cada microservicio; `clean` está
deshabilitado. Antes de intervenir, revisar el historial del servicio afectado:

```bash
docker compose exec catalog-db sh -lc \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT installed_rank, version, description, success FROM flyway_schema_history ORDER BY installed_rank"'
```

No editar una migración versionada que ya fue aplicada ni borrar
`flyway_schema_history`. Corregir el script antes de desplegarlo o agregar una nueva
migración compatible. Conservar el volumen permite que el servicio retome desde la
última versión válida.

### Pago simulado pendiente tras un fallo

El resultado simulado y sus eventos quedan en la base de Order. Para inspeccionar
trabajo pendiente sin modificarlo:

```bash
docker compose exec order-db sh -lc \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT id, compra_id, estado, motivo FROM pagos WHERE estado = '\''PENDIENTE'\'' ORDER BY created_at"'
docker compose exec order-db sh -lc \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT count(*) AS eventos_pendientes FROM order_outbox WHERE publicado = FALSE"'
```

Después de recuperar PostgreSQL, Catalog o RabbitMQ, reiniciar únicamente Order:

```bash
docker compose restart order-service
docker compose logs --since=5m order-service
```

Order recupera las operaciones durables y vuelve a publicar su outbox conservando
`eventId` y `traceId`. Si el cliente no recibió la respuesta HTTP, debe repetir la
misma intención con la misma `Idempotency-Key` y el mismo cuerpo; cambiar el cuerpo
con esa clave produce conflicto. No se deben actualizar estados manualmente.

### Outbox y Dead Letter Queues

Catalog y Order conservan eventos no confirmados con `publicado = FALSE`; Payment
usa estados `PENDING`, `PUBLISHED` y `DEAD`. Se pueden contar sin alterar evidencia:

```bash
docker compose exec catalog-db sh -lc \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT count(*) FROM catalog_outbox WHERE publicado = FALSE"'
docker compose exec payment-db sh -lc \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT status, count(*) FROM payment_outbox GROUP BY status ORDER BY status"'
docker compose exec rabbitmq rabbitmqctl list_queues \
  name messages_ready messages_unacknowledged
```

Las DLQ actuales incluyen `auth.events.dlq`, `notification.events.dlq`,
`catalog.cuentas-anonimizadas.dlq`, `order.payment-results.dlq` y
`payment.events.dlq`. Antes de reinyectar un mensaje:

1. guardar `eventId`, `traceId`, routing key, payload y error;
2. corregir la causa y comprobar que el consumidor es idempotente;
3. reinyectar el mismo sobre, sin generar una identidad nueva;
4. confirmar el efecto en la base y recién entonces retirar la copia de la DLQ.

Nunca purgar una DLQ como mecanismo de recuperación. Reiniciar el productor basta
para un outbox pendiente; un mensaje que ya llegó a DLQ requiere revisión explícita.

### Correo, enlaces y Firebase

La configuración predeterminada entrega correo en Mailpit, visible en
<http://localhost:8025>. Para SMTP externo, definir `SMTP_HOST`, `SMTP_PORT`,
`SMTP_AUTH`, `SMTP_STARTTLS`, `SMTP_USERNAME`, `SMTP_PASSWORD` y `SMTP_FROM` solo
en `.env` o en el gestor de secretos. `FRONTEND_URL` y `RESET_PASSWORD_URL` deben
apuntar a URLs públicas válidas del cliente que abrirá los enlaces.

FCM está apagado por defecto. Para habilitarlo se debe montar una credencial de
Firebase Admin fuera del repositorio y usar `FCM_CREDENTIALS_FILE`; la alternativa
`FCM_CREDENTIALS_JSON` se reserva para inyección desde un gestor de secretos. Nunca
copiar ese JSON a `.env.example`, al frontend ni a una variable `VITE_*`. Si FCM
falla, Notification registra y reintenta el push sin bloquear el correo ni
WebSocket.

## 4. Diagnóstico por `traceId`

Para reproducir una petición HTTP con un identificador conocido, enviar cabeceras
B3 válidas. El trace tiene 32 caracteres hexadecimales y el span 16:

```bash
TRACE_ID=$(openssl rand -hex 16)
SPAN_ID=$(openssl rand -hex 8)
curl --fail http://localhost:18080/v1/catalog/campus \
  -H "X-B3-TraceId: $TRACE_ID" \
  -H "X-B3-SpanId: $SPAN_ID" \
  -H 'X-B3-Sampled: 1'
echo "$TRACE_ID"
```

Consultar el valor impreso directamente en la API de Zipkin:

```bash
curl --fail "http://localhost:9411/api/v2/trace/$TRACE_ID"
```

También puede pegarse en **Trace ID** de <http://localhost:9411> para consultar la
traza completa. Con muestreo `1.0`, la solicitud anterior debe mostrar spans de
Gateway y Catalog. Una solicitud exitosa no siempre genera una línea de aplicación;
si la operación sí registra actividad o falla, los logs también pueden filtrarse:

```bash
docker compose logs api-gateway catalog-service | grep "$TRACE_ID"
```

`X-Trace-Id` tiene otro propósito: Auth lo incorpora a eventos de registro,
verificación y recuperación para correlacionarlos a través de RabbitMQ. No reemplaza
las cabeceras B3 de trazabilidad HTTP. Para seguir un evento:

```bash
EVENT_TRACE=demo-correo-001
curl --fail --request POST http://localhost:18080/v1/auth/password/recovery \
  --header 'Content-Type: application/json' \
  --header "X-Trace-Id: $EVENT_TRACE" \
  --data '{"email":"comprador@cloudcoffee.dev"}'
docker compose logs auth-service notification-service | grep "$EVENT_TRACE"
```

Ante un error de dominio, revisar además la propiedad `traceId` de la respuesta
`application/problem+json` y buscarla de la misma manera.

## 5. Verificación de esta guía

El procedimiento se verificó el 28 de noviembre de 2026 desde una copia limpia de
la base `572c2a8`, con Docker Engine `29.1.3` y Docker Compose `v5.5.0`:

```bash
./scripts/setup-dev-environment.sh
./scripts/smoke-compose.sh
docker compose down
./scripts/smoke-compose.sh
docker compose restart order-service
./scripts/smoke-compose.sh --check-only
```

La preparación creó `.env` y llaves JWT locales, y validó Compose. El primer build
frío reveló que 300 segundos no alcanzaban para compilar todos los módulos, por lo
que el smoke ahora permite 600 segundos por etapa. La segunda ejecución reutilizó
imágenes y volúmenes sin borrar datos y confirmó 16 healthchecks: Zipkin, RabbitMQ,
Mailpit, cinco bases, cinco microservicios, Gateway y web. También comprobó salud
del Gateway, catálogo público y aplicación web.

Finalmente, Order se reinició de manera aislada y recuperó su estado saludable; el
`--check-only` terminó con código `0` y `Smoke HTTP completado correctamente`.
