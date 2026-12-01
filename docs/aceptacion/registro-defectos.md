# Registro de Defectos y Observaciones (INT2-84)

| ID | Resumen | Severidad | Flujo afectado | Servicio / Artefacto | Estado | Bloqueo |
|---|---|---|---|---|---|---|
| `DEF-001` | Payload estático en carpeta 7 de Postman falla contra orden seed de 2 ítems | Baja (tooling QA) | Revisión de órdenes no retiradas vía Newman (`INT2-37`) | `docs/postman/CloudCoffee.postman_collection.json` | Abierto (fuera de alcance funcional backend) | No bloquea backend (`RevisionNoRetiradoIntegrationTests` PASS) |
| `DEF-002` | Rate-limiting (`HTTP 429` / missing artifact) en `repo.maven.apache.org` bajo runners paralelos de CI | Media (infra CI) | Jobs paralelos Maven en `.github/workflows/backend-ci.yml` | `backend/Dockerfile` (mitigado) / `.github/workflows/backend-ci.yml` | Mitigado en Docker; transitorio en Maven CI | No bloquea ejecución con caché o reintento |

---

## Detalle de `DEF-001`

- **Flujo afectado**: Carpeta `7. Pedidos No Retirados (INT2-127)` de [CloudCoffee.postman_collection.json](../../docs/postman/CloudCoffee.postman_collection.json).
- **Pasos para reproducir**:
  1. Levantar entorno limpio con perfil `dev` (`./scripts/smoke-compose.sh`), que siembra la orden `CC-DEV-0007` (`8888...8807`) en estado `NO_RETIRADO_PENDIENTE_REVISION` con 2 ítems (`Café americano` x3, `Medialuna` x2).
  2. Ejecutar `npx --yes newman run docs/postman/CloudCoffee.postman_collection.json -e docs/postman/CloudCoffee.postman_environment.json --env-var "seedPassword=CafeDemo123!"`.
- **Resultado esperado**: La solicitud `Resolver orden no retirada` envía decisiones cuya suma coincide con todos los ítems de la orden capturada y obtiene `200 OK`.
- **Resultado observado**: El script de Postman captura únicamente `items[0].ordenItemId` y envía un cuerpo fijo de suma `2` (`REINGRESAR: 1`, `DESCARTAR: 1`), por lo que `order-service` responde correctamente `400 Bad Request` al exigir que la suma coincida con las unidades originales (`[3, 2]`), generando 4 aserciones fallidas en Newman (`147/151` aprobadas).
- **Servicio responsable**: Colección Postman (`INT2-37`), no el backend (`order-service` cumple correctamente la validación de dominio de `INT2-127`).

## Detalle de `DEF-002`

- **Flujo afectado**: Jobs paralelos de GitHub Actions cuando descargan dependencias simultáneamente desde `repo.maven.apache.org`.
- **Evidencia**: Fallo previo `HTTP 429` en `mvnw` dentro de Docker (ya corregido en `backend/Dockerfile` usando `maven:3.9-eclipse-temurin-21-alpine`) y fallo transitorio puntual en resolución de artefactos de `catalog-service` resuelto al reintentar el job.
