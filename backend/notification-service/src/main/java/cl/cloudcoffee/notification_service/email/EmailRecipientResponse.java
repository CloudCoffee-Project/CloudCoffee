package cl.cloudcoffee.notification_service.email;

import java.util.UUID;

public record EmailRecipientResponse(UUID usuarioId, String email) {
}
