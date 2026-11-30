# Fixtures de desarrollo y escenarios integrados (INT2-57)

Guía de uso de los datos de prueba deterministas e idempotentes para los cuatro roles (`CLIENTE`, `CAJERO`, `ADMIN_CAFETERIA`, `SUPER_ADMIN`) y los flujos completos de compra, pago simulado, retiro, no retirados, seguimientos y notificaciones.

---

## 1. Estrategia y habilitación segura

Los fixtures utilizan **migraciones repetibles de Flyway** (`classpath:db/seed/dev/R__seed_*.sql`) activadas **exclusivamente** cuando el perfil Spring `dev` está activo (`application-dev.yml` en `auth-service`, `catalog-service`, `order-service` y `notification-service`):

```dotenv
AUTH_SPRING_PROFILES=docker,dev
CATALOG_SPRING_PROFILES=docker,dev
ORDER_SPRING_PROFILES=docker,dev
NOTIFICATION_SPRING_PROFILES=docker,dev
```

- **Fuera del perfil `dev`** (por ejemplo en producción o en suites de CI contra PostgreSQL sin `dev`), Flyway **no** ejecuta `db/seed/dev`.
- **Qué variables NO deben usarse en producción:** no incluir `dev` en `*_SPRING_PROFILES`, no usar `ORDER_PAYMENT_PROVIDER=simulado` ni `PAYMENT_PROVIDER=disabled`, y reemplazar las llaves JWT e `INTERNAL_SERVICE_TOKEN` locales por secretos propios.

---

## 2. Iniciar desde cero, ejecutar y repetir la carga

1. Preparar `.env` y llaves JWT locales:
   ```bash
   ./scripts/setup-dev-environment.sh
   ```
2. Levantar el entorno completo desde bases vacías:
   ```bash
   docker compose up --build -d
   ./scripts/smoke-compose.sh --check-only
   ```
3. **Repetición segura (idempotencia):** todas las sentencias usan `MERGE INTO ... WHEN NOT MATCHED THEN INSERT` (o `UPDATE` sin alterar stock ni estados operacionales de compras/órdenes/pagos). Volver a ejecutar los seeds **no duplica** usuarios, productos, ofertas, compras, pagos, seguimientos ni dispositivos, y **no** incrementa ni sobrescribe stock modificado por reservas o pruebas activas.
4. **Restaurar el escenario inicial:** si necesitas reiniciar stock y estados modificados durante pruebas manuales o Newman:
   ```bash
   docker compose down -v
   docker compose up -d
   ```

---

## 3. Cuentas de desarrollo y asignaciones (Auth)

> Las contraseñas se almacenan como hash BCrypt en `R__seed_usuarios_desarrollo.sql`. Para desarrollo local, la contraseña de ejemplo de estas cuentas figura documentada en ese archivo y se configura manualmente en `seedPassword` al usar Postman/Newman.

| UUID | Correo | Rol | Cafetería asignada | Estado |
| --- | --- | --- | --- | --- |
| `66666666-6666-4666-8666-666666666601` | `comprador@cloudcoffee.dev` | `CLIENTE` | — | Activo, verificado (Cliente A) |
| `66666666-6666-4666-8666-666666666608` | `comprador.b@cloudcoffee.dev` | `CLIENTE` | — | Activo, verificado (Cliente B) |
| `66666666-6666-4666-8666-666666666602` | `cajero.central@cloudcoffee.dev` | `CAJERO` | Cafetería Central | Activo, verificado |
| `66666666-6666-4666-8666-666666666603` | `admin.central@cloudcoffee.dev` | `ADMIN_CAFETERIA` | Cafetería Central | Activo, verificado |
| `66666666-6666-4666-8666-666666666604` | `cajero.patio@cloudcoffee.dev` | `CAJERO` | Cafetería Patio Norte | Activo, verificado |
| `66666666-6666-4666-8666-666666666605` | `admin.patio@cloudcoffee.dev` | `ADMIN_CAFETERIA` | Cafetería Patio Norte | Activo, verificado |
| `66666666-6666-4666-8666-666666666606` | `cajero.sinasignar@cloudcoffee.dev` | `CAJERO` | Sin asignación | Activo, verificado |
| `66666666-6666-4666-8666-666666666609` | `cajero.desactivado@cloudcoffee.dev` | `CAJERO` | Sin asignación | Desactivado (`activo=false`) |
| `66666666-6666-4666-8666-666666666607` | `superadmin@cloudcoffee.dev` | `SUPER_ADMIN` | — | Activo, verificado |

---

## 4. Campus, cafeterías, productos y stock (Catalog)

### Campus y cafeterías

| Tipo | UUID | Nombre | Estado |
| --- | --- | --- | --- |
| Campus | `11111111-1111-4111-8111-111111111111` | Campus San Francisco | Activo |
| Campus | `11111111-1111-4111-8111-111111111112` | Campus San Juan Pablo II | Activo |
| Cafetería | `44444444-4444-4444-8444-444444444444` | Cafetería Central (San Francisco) | `OPEN` |
| Cafetería | `44444444-4444-4444-8444-444444444445` | Cafetería Biblioteca (San Francisco) | `OPEN` |
| Cafetería | `44444444-4444-4444-8444-444444444446` | Cafetería Ingeniería (San Francisco) | `CLOSED` |
| Cafetería | `44444444-4444-4444-8444-444444444447` | Cafetería Patio Norte (San Juan Pablo II) | `OPEN` |
| Cafetería | `44444444-4444-4444-8444-444444444448` | Kiosko Gimnasio (San Juan Pablo II) | `MAINTENANCE` |

### Ofertas destacadas para pruebas

| Oferta UUID | Producto | Cafetería | Precio (CLP) | Stock inicial | Condición |
| --- | --- | --- | --- | --- | --- |
| `55555555-5555-4555-8555-555555555501` | Café americano | Central | 1500 | 40 | Stock normal |
| `55555555-5555-4555-8555-555555555508` | Café americano | Biblioteca | 1300 | 3 | Multi-cafetería / precio menor |
| `55555555-5555-4555-8555-555555555515` | Medialuna | Biblioteca | 950 | 1 | Última unidad (`stock=1`) |
| `55555555-5555-4555-8555-555555555503` | Latte de vainilla | Central | 2600 | 0 | Agotada (`AVAILABLE`, `disponible=false`) |
| `55555555-5555-4555-8555-555555555507` | Agua mineral | Central | 1000 | 0 | Agotada (`OUT_OF_STOCK`) |
| `55555555-5555-4555-8555-555555555516` | Brownie | Central | 1200 | 5 | Oferta retirada (`administrative_active=false`) |
| `55555555-5555-4555-8555-55555555550c` | Café americano | Ingeniería | 1100 | 50 | Cafetería `CLOSED` |
| Producto `3333...333f` | Té verde retirado | — | — | — | Producto inactivo (`status=INACTIVE`) |

---

## 5. Compras, órdenes y pagos simulados (Order)

### Compras mínimas base (compatibilidad INT2-76)
- `77777777-7777-4777-8777-777777777701` (Cliente A, `3700` CLP, sin pago aún — permite simular `aprobar`/`rechazar`/`pendiente`).
- `77777777-7777-4777-8777-777777777702` (Cliente A, `900` CLP).
- `77777777-7777-4777-8777-777777777703` (Cajero Central, `1500` CLP — compra ajena para Cliente A).

### Escenarios completos preconfigurados (INT2-57)

| Compra UUID | Orden(es) UUID | Cliente | Cafetería | Estado orden | Pago simulado | Propósito |
| --- | --- | --- | --- | --- | --- | --- |
| `...7710` | `8888...8801` | Cliente A | Central | `REVISION_REQUERIDA` | — | Compra en revisión |
| `...7711` | `8888...8802`, `8888...8803` | Cliente A | Central + Biblioteca | `PENDIENTE_PAGO` | — | Compra multi-cafetería |
| `...7712` | `8888...8804` | Cliente A | Central | `PAGADO` | `APROBADO` | Pagada, aún no marcada lista |
| `...7713` | `8888...8805` | Cliente A | Central | `LISTO_PARA_RETIRO` | `APROBADO` | Lista con plazo vigente (QR emitido vía API `/listo` sobre `...8804`) |
| `...7714` | `8888...8806` | Cliente A | Central | `ENTREGADO` | `APROBADO` | Ya entregada (boleta y conflicto) |
| `...7715` | `8888...8807` | Cliente A | Central | `NO_RETIRADO_PENDIENTE_REVISION` | `APROBADO` | 2 ítems (cant. 3 y 2) para decisión mixta `REINGRESAR`/`DESCARTAR` |
| `...7716` | `8888...8808` | Cliente A | Patio Norte | `NO_RETIRADO_PENDIENTE_REVISION` | `APROBADO` | No retirada de cafetería ajena para cajero Central |
| `...7717` | `8888...8809` | Cliente A | Central | `NO_RETIRADO_FINAL` | `APROBADO` | Ya cerrada con auditoría para probar conflicto/repetición |
| `...7718` | `8888...8810` | Cliente A | Central | `CANCELADO` | `RECHAZADO` | Pago rechazado simulado |
| `...7719` | `8888...8811` | Cliente A | Central | `PENDIENTE_PAGO` | `PENDIENTE` | Pago en escenario pendiente |
| `...771a` | `8888...8812` | Cliente B | Central | `PAGADO` | `APROBADO` | Compra perteneciente a Cliente B |

*(Los IDs dinámicos generados durante corridas de la colección de INT2-37 —como nuevas compras, órdenes y `qrCodigo`— se capturan en las variables del environment de Postman.)*

---

## 6. Seguimientos y dispositivos ficticios

- **Seguimientos (`product_follow` en Catalog):**
  - Cliente A (`...601`): sigue `Latte de vainilla` en Central (`9999...9901`) y `Agua mineral` general (`9999...9902`).
  - Cliente B (`...608`): sigue `Latte de vainilla` en Central (`9999...9903`, compartido) y `Medialuna` en Patio Norte (`9999...9904`).
- **Dispositivos (`notification_device_token` en Notification):**
  - Cliente A: `dev-fcm-cliente-a-android` (`ANDROID` / `FCM`, `dddd...0001`).
  - Cliente B: `dev-apns-cliente-b-ios` (`IOS` / `APNS`, `dddd...0002`).
