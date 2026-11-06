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
