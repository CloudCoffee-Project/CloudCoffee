-- INT2-79: auditoría de la entrega única. ordenes.entregado_at ya existe (V4); quién entregó se registra
-- junto a la credencial de retiro. Ambas columnas se llenan juntas y una sola vez.
ALTER TABLE orden_retiros ADD COLUMN entregado_por UUID;
ALTER TABLE orden_retiros ADD COLUMN entregado_at TIMESTAMP;
ALTER TABLE orden_retiros ADD CONSTRAINT chk_retiro_entrega
    CHECK ((entregado_por IS NULL AND entregado_at IS NULL) OR (entregado_por IS NOT NULL AND entregado_at IS NOT NULL));
