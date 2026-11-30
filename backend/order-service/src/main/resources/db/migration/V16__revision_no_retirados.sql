-- INT2-127: diario durable de revisión de órdenes no retiradas y auditoría por ítem.
CREATE TABLE revisiones_no_retirados (
    id UUID PRIMARY KEY,
    orden_id UUID NOT NULL REFERENCES ordenes(id) ON DELETE RESTRICT,
    compra_id UUID NOT NULL REFERENCES compras(id) ON DELETE RESTRICT,
    actor_id UUID NOT NULL,
    cafeteria_id UUID NOT NULL,
    clave UUID NOT NULL,
    hash_cuerpo VARCHAR(64) NOT NULL,
    plan TEXT NOT NULL,
    fase VARCHAR(12) DEFAULT 'PENDIENTE' NOT NULL CHECK (fase IN ('PENDIENTE', 'TERMINADA')),
    status INTEGER,
    respuesta TEXT,
    trace_id VARCHAR(32) NOT NULL,
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL,
    completed_at TIMESTAMP,
    CONSTRAINT uk_rev_no_retirado_intencion UNIQUE (actor_id, orden_id, clave),
    CONSTRAINT chk_rev_no_retirado_resultado CHECK (
        (fase = 'PENDIENTE' AND status IS NULL AND respuesta IS NULL AND completed_at IS NULL) OR
        (fase = 'TERMINADA' AND status IS NOT NULL AND status IN (200, 400, 403, 404, 409)
            AND respuesta IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX idx_rev_no_retirado_orden_fase ON revisiones_no_retirados (orden_id, fase);
CREATE INDEX idx_rev_no_retirado_pendiente ON revisiones_no_retirados (fase, updated_at, id);

CREATE TABLE orden_no_retirado_revisiones (
    id UUID PRIMARY KEY,
    orden_id UUID NOT NULL UNIQUE REFERENCES ordenes(id) ON DELETE RESTRICT,
    revisado_por UUID NOT NULL,
    revisado_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP NOT NULL
);

CREATE TABLE orden_no_retirado_decisiones (
    id UUID PRIMARY KEY,
    revision_id UUID NOT NULL REFERENCES orden_no_retirado_revisiones(id) ON DELETE RESTRICT,
    orden_id UUID NOT NULL REFERENCES ordenes(id) ON DELETE RESTRICT,
    orden_item_id UUID NOT NULL REFERENCES orden_items(id) ON DELETE RESTRICT,
    oferta_id UUID NOT NULL,
    producto_id UUID NOT NULL,
    decision VARCHAR(16) NOT NULL CHECK (decision IN ('REINGRESAR', 'DESCARTAR')),
    cantidad INTEGER NOT NULL CHECK (cantidad BETWEEN 1 AND 100),
    reingresado BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT uk_no_retirado_item_decision UNIQUE (orden_item_id, decision)
);
CREATE INDEX idx_no_retirado_dec_orden ON orden_no_retirado_decisiones (orden_id, orden_item_id);
