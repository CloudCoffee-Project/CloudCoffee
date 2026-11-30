package cl.cloudcoffee.auth_service.controller;

import cl.cloudcoffee.auth_service.service.NotificationRecipientService;
import cl.cloudcoffee.errors.BusinessException;
import java.net.URI;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Provides notification-service with the verified email of an active purchase owner only. */
@RestController
@RequestMapping("/internal/servicios/destinatarios-correo")
public class InternalNotificationRecipientController {

    private final NotificationRecipientService recipients;

    public InternalNotificationRecipientController(NotificationRecipientService recipients) {
        this.recipients = recipients;
    }

    public record RecipientEmailResponse(UUID usuarioId, String email) {
    }

    @GetMapping("/{usuarioId}")
    public RecipientEmailResponse email(@PathVariable UUID usuarioId) {
        return recipients.emailClienteActivoVerificado(usuarioId)
                .map(email -> new RecipientEmailResponse(usuarioId, email))
                .orElseThrow(() -> new BusinessException(HttpStatus.NOT_FOUND,
                        URI.create("/problems/destinatario-no-disponible"), "Destinatario no disponible",
                        "No existe un cliente activo con correo verificado para esta notificación."));
    }
}
