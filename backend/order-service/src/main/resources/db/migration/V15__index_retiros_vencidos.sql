-- INT2-126: el worker filtra por estado y recorre los plazos de retiro vencidos.
-- El índice compuesto es compatible con PostgreSQL y H2 (usado en pruebas/CI).
CREATE INDEX idx_ordenes_retiro_vencido
    ON ordenes (estado, retiro_hasta, id);
