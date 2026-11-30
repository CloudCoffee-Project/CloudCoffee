-- INT2-65: cuentas de prueba. Solo se cargan con el perfil `dev`
-- (application-dev.yml agrega classpath:db/seed/dev a spring.flyway.locations).
--
-- Contraseña de todas las cuentas: CafeDemo123!  (hash BCrypt, costo 10)
-- Los cafeteria_id son los UUID fijos del seed de catalog-service (INT2-36):
--   44444444-4444-4444-8444-444444444444  Cafetería Central      (Campus San Francisco)
--   44444444-4444-4444-8444-444444444447  Cafetería Patio Norte  (Campus San Juan Pablo II)
--
-- Migración repetible e idempotente: UUID fijos y MERGE por id.

MERGE INTO usuarios t
USING (VALUES
    ('66666666-6666-4666-8666-666666666601', 'comprador@cloudcoffee.dev',          'CLIENTE',         'Camila', 'Compradora',   TRUE),
    ('66666666-6666-4666-8666-666666666602', 'cajero.central@cloudcoffee.dev',     'CAJERO',          'Carlos', 'Central',      TRUE),
    ('66666666-6666-4666-8666-666666666603', 'admin.central@cloudcoffee.dev',      'ADMIN_CAFETERIA', 'Andrea', 'Central',      TRUE),
    ('66666666-6666-4666-8666-666666666604', 'cajero.patio@cloudcoffee.dev',       'CAJERO',          'Pedro',  'Patio Norte',  TRUE),
    ('66666666-6666-4666-8666-666666666605', 'admin.patio@cloudcoffee.dev',        'ADMIN_CAFETERIA', 'Paula',  'Patio Norte',  TRUE),
    ('66666666-6666-4666-8666-666666666606', 'cajero.sinasignar@cloudcoffee.dev',  'CAJERO',          'Simón',  'Sin Asignar',  TRUE),
    ('66666666-6666-4666-8666-666666666607', 'superadmin@cloudcoffee.dev',         'SUPER_ADMIN',     'Sofía',  'Plataforma',   TRUE),
    ('66666666-6666-4666-8666-666666666608', 'comprador.b@cloudcoffee.dev',        'CLIENTE',         'Bruno',  'Comprador B',  TRUE),
    ('66666666-6666-4666-8666-666666666609', 'cajero.desactivado@cloudcoffee.dev', 'CAJERO',          'Diego',  'Desactivado',  FALSE),
    ('66666666-6666-4666-8666-66666666660a', 'cajero.biblioteca@cloudcoffee.dev',  'CAJERO',          'Bárbara','Biblioteca',   TRUE)
) AS s (id, email, rol, nombre, apellido, activo)
ON t.id = CAST(s.id AS UUID)
WHEN MATCHED THEN
    UPDATE SET email = s.email, rol = s.rol, nombre = s.nombre, apellido = s.apellido,
               password_hash = '$2a$10$FbsJlpdvfABBggOgqWlMRupXVSXTODBh7lDUfQ.5Tq2j.k4mHvNXq',
               verificado = TRUE, activo = s.activo, eliminado = FALSE, updated_at = CURRENT_TIMESTAMP
WHEN NOT MATCHED THEN
    INSERT (id, email, password_hash, rol, nombre, apellido, telefono, verificado, activo, eliminado, created_at)
    VALUES (CAST(s.id AS UUID), s.email, '$2a$10$FbsJlpdvfABBggOgqWlMRupXVSXTODBh7lDUfQ.5Tq2j.k4mHvNXq',
            s.rol, s.nombre, s.apellido, '+56 9 0000 0000', TRUE, s.activo, FALSE, CURRENT_TIMESTAMP);

MERGE INTO asignaciones_cafeteria t
USING (VALUES
    ('66666666-6666-4666-8666-666666666602', '44444444-4444-4444-8444-444444444444'),
    ('66666666-6666-4666-8666-666666666603', '44444444-4444-4444-8444-444444444444'),
    ('66666666-6666-4666-8666-666666666604', '44444444-4444-4444-8444-444444444447'),
    ('66666666-6666-4666-8666-666666666605', '44444444-4444-4444-8444-444444444447'),
    ('66666666-6666-4666-8666-66666666660a', '44444444-4444-4444-8444-444444444445')
) AS s (usuario_id, cafeteria_id)
ON t.usuario_id = CAST(s.usuario_id AS UUID)
WHEN MATCHED THEN
    UPDATE SET cafeteria_id = CAST(s.cafeteria_id AS UUID)
WHEN NOT MATCHED THEN
    INSERT (usuario_id, cafeteria_id, created_at)
    VALUES (CAST(s.usuario_id AS UUID), CAST(s.cafeteria_id AS UUID), CURRENT_TIMESTAMP);

-- El cajero sin asignación existe para probar que no opera ninguna cafetería.
-- SUPER_ADMIN (historial de notificaciones, INT2-67) tampoco hereda permisos de personal.
DELETE FROM asignaciones_cafeteria
WHERE usuario_id IN ('66666666-6666-4666-8666-666666666606', '66666666-6666-4666-8666-666666666607');
