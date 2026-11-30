package cl.cloudcoffee.catalog_service.dto;

import java.util.UUID;

public record ReenterStockRequest(
        UUID orderId,
        UUID offerId,
        UUID actorId,
        UUID idempotencyKey,
        Integer quantity,
        String note) {
}
