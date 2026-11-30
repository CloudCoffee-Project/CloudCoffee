package cl.cloudcoffee.order_service.dto;

import java.util.List;
import java.util.UUID;

public record RevisarNoRetiradoRequest(List<ItemDecisionRequest> items) {

    public record ItemDecisionRequest(
            UUID ordenItemId,
            UUID ofertaId,
            DecisionNoRetirado decision,
            Integer cantidad) {
    }
}
