package cl.cloudcoffee.order_service.dto;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public record RevisionNoRetiradoResponse(
        OrdenResponse orden,
        UUID revisadoPor,
        Instant revisadoAt,
        List<DecisionItemResponse> items) {

    public record DecisionItemResponse(
            UUID ordenItemId,
            UUID ofertaId,
            UUID productoId,
            DecisionNoRetirado decision,
            int cantidad,
            boolean reingresado) {
    }
}
