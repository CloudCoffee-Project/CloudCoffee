package cl.cloudcoffee.notification_service.email;

import cl.cloudcoffee.notification_service.messaging.CloudCoffeeEvent;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.util.UriComponentsBuilder;
import org.thymeleaf.context.Context;

@Service
public class NotificationEmailDeliveryService {

    private static final Logger LOGGER = LoggerFactory.getLogger(NotificationEmailDeliveryService.class);
    private static final String EMAIL_CHANNEL = "EMAIL";
    private static final String PURCHASE_CREATED = "PURCHASE_CREATED";
    private static final String PURCHASE_PAID = "PURCHASE_PAID";
    private static final String PURCHASE_REJECTED = "PURCHASE_REJECTED";
    private static final String ORDER_READY = "ORDER_READY";
    private static final String ORDER_DELIVERED = "ORDER_DELIVERED";
    private static final int MAX_ATTEMPTS = 3;
    private static final int BATCH_SIZE = 20;

    private final NotificationEmailDeliveryRepository deliveries;
    private final EmailRecipientDirectory recipients;
    private final EmailService emailService;
    private final String frontendUrl;
    private final String mobileUrl;
    private final long retryInitialDelaySeconds;

    public NotificationEmailDeliveryService(
            NotificationEmailDeliveryRepository deliveries,
            EmailRecipientDirectory recipients,
            EmailService emailService,
            @Value("${app.frontend.url}") String frontendUrl,
            @Value("${app.mobile.url:cloudcoffee://}") String mobileUrl,
            @Value("${app.email.retry.initial-delay-seconds:30}") long retryInitialDelaySeconds
    ) {
        this.deliveries = deliveries;
        this.recipients = recipients;
        this.emailService = emailService;
        this.frontendUrl = frontendUrl;
        this.mobileUrl = mobileUrl;
        if (retryInitialDelaySeconds < 0) {
            throw new IllegalArgumentException("app.email.retry.initial-delay-seconds no puede ser negativo.");
        }
        this.retryInitialDelaySeconds = retryInitialDelaySeconds;
    }

    @Transactional
    public void enqueueOrderEvent(CloudCoffeeEvent event) {
        Optional<DeliveryContent> content = contentFor(event);
        if (content.isEmpty()) {
            return;
        }
        if (deliveries.existsByEventIdAndChannel(event.eventId(), EMAIL_CHANNEL)) {
            return;
        }
        DeliveryContent item = content.get();
        UUID deliveryId = UUID.nameUUIDFromBytes((event.eventId() + ":" + EMAIL_CHANNEL)
                .getBytes(StandardCharsets.UTF_8));
        deliveries.save(new NotificationEmailDelivery(deliveryId, event.eventId(), event.eventType(),
                item.type(), item.recipientUserId(), item.purchaseId(), item.orderId(),
                item.amount(), item.currency(), item.paymentState(), Instant.now()));
    }

    @Transactional
    public void processPending() {
        Instant now = Instant.now();
        for (NotificationEmailDelivery delivery : deliveries.lockDueDeliveries(now, PageRequest.of(0, BATCH_SIZE))) {
            if (delivery.isDue(now)) {
                deliver(delivery);
            }
        }
    }

    private void deliver(NotificationEmailDelivery delivery) {
        Instant now = Instant.now();
        delivery.beginAttempt(now);
        try {
            Optional<String> email = recipients.verifiedClientEmail(delivery.getRecipientUserId());
            if (email.isEmpty()) {
                delivery.markDead("recipient_not_available", Instant.now());
                LOGGER.warn("Correo enviado a DLQ por destinatario no disponible: eventId={}, deliveryId={}",
                        delivery.getEventId(), delivery.getId());
                return;
            }
            Context context = contextFor(delivery);
            EmailContent message = emailContent(delivery, context);
            emailService.enviarCorreo(email.get(), message.subject(), message.template(), context);
            delivery.markSent(Instant.now());
            LOGGER.info("Correo de compra/retiro entregado: eventId={}, deliveryId={}, type={}, attempt={}",
                    delivery.getEventId(), delivery.getId(), delivery.getNotificationType(),
                    delivery.getAttemptCount());
        } catch (RuntimeException exception) {
            String errorCode = exception.getClass().getSimpleName();
            if (delivery.getAttemptCount() >= MAX_ATTEMPTS) {
                delivery.markDead(errorCode, Instant.now());
                LOGGER.error("Correo agotó reintentos y se movió a DLQ: eventId={}, deliveryId={}, "
                                + "attempt={}, errorCode={}",
                        delivery.getEventId(), delivery.getId(), delivery.getAttemptCount(), errorCode);
                return;
            }
            long delaySeconds = retryInitialDelaySeconds << (delivery.getAttemptCount() - 1);
            delivery.scheduleRetry(Instant.now().plusSeconds(delaySeconds), errorCode);
            LOGGER.warn("Fallo de correo; reintento programado sin afectar otros canales: eventId={}, "
                            + "deliveryId={}, attempt={}, retryInSeconds={}, errorCode={}",
                    delivery.getEventId(), delivery.getId(), delivery.getAttemptCount(), delaySeconds, errorCode);
        }
    }

    private Context contextFor(NotificationEmailDelivery delivery) {
        Context context = new Context();
        context.setVariable("compraId", delivery.getPurchaseId());
        context.setVariable("ordenId", delivery.getOrderId());
        context.setVariable("montoTotal", delivery.getAmount());
        context.setVariable("moneda", delivery.getCurrency());
        context.setVariable("notificationType", delivery.getNotificationType());
        context.setVariable("resultadoPago", paymentResult(delivery.getPaymentState()));
        context.setVariable("compraUrl", purchaseUrl(delivery.getPurchaseId()));
        context.setVariable("appUrl", appUrl(delivery));
        return context;
    }

    private EmailContent emailContent(NotificationEmailDelivery delivery, Context context) {
        return switch (delivery.getNotificationType()) {
            case PURCHASE_CREATED -> new EmailContent("Recibimos tu compra - CloudCoffee", "compra", context);
            case PURCHASE_PAID -> new EmailContent("Pago aprobado - CloudCoffee", "compra", context);
            case PURCHASE_REJECTED -> new EmailContent("Resultado de tu compra - CloudCoffee", "compra", context);
            case ORDER_READY -> new EmailContent("Tu orden está lista para retirar - CloudCoffee",
                    "orden-lista", context);
            case ORDER_DELIVERED -> new EmailContent("Retiro completado - CloudCoffee",
                    "orden-entregada", context);
            default -> throw new IllegalStateException("Tipo de correo no soportado.");
        };
    }

    private URI purchaseUrl(UUID purchaseId) {
        return UriComponentsBuilder.fromUriString(frontendUrl)
                .pathSegment("compras", purchaseId.toString())
                .build().encode().toUri();
    }

    private URI appUrl(NotificationEmailDelivery delivery) {
        String path = delivery.getOrderId() == null
                ? "mis-compras"
                : "orden/" + delivery.getOrderId();
        String base = mobileUrl.endsWith("://") ? mobileUrl : mobileUrl.replaceAll("/+$", "") + "/";
        return URI.create(base + path);
    }

    private static String paymentResult(String state) {
        return "aprobado".equals(state) || "rechazado".equals(state) ? state : null;
    }

    private static Optional<DeliveryContent> contentFor(CloudCoffeeEvent event) {
        if (event.eventType().equals("order.compra.creada.v1")) {
            return content(event, PURCHASE_CREATED, null, stringValue(event.payload().get("estado")));
        }
        if (event.eventType().equals("order.pago.resultado.v1")) {
            String state = stringValue(event.payload().get("estado"));
            if (!"aprobado".equals(state) && !"rechazado".equals(state)) {
                return Optional.empty();
            }
            return content(event, "aprobado".equals(state) ? PURCHASE_PAID : PURCHASE_REJECTED,
                    null, state);
        }
        if (event.eventType().equals("order.orden.estado-cambiado.v1")
                && "listo_para_retiro".equals(stringValue(event.payload().get("estado")))) {
            return content(event, ORDER_READY, requiredUuid(event.payload().get("ordenId")), null);
        }
        if (event.eventType().equals("order.orden.entregada.v1")) {
            return content(event, ORDER_DELIVERED, requiredUuid(event.payload().get("ordenId")), null);
        }
        return Optional.empty();
    }

    private static Optional<DeliveryContent> content(
            CloudCoffeeEvent event,
            String type,
            UUID orderId,
            String paymentState
    ) {
        UUID recipient = requiredUuid(event.payload().get("clienteId"));
        UUID purchaseId = requiredUuid(event.payload().get("compraId"));
        if (recipient == null || purchaseId == null || (orderId == null
                && (ORDER_READY.equals(type) || ORDER_DELIVERED.equals(type)))) {
            LOGGER.warn("Correo omitido por falta de identificadores canónicos: eventId={}, eventType={}",
                    event.eventId(), event.eventType());
            return Optional.empty();
        }
        return Optional.of(new DeliveryContent(type, recipient, purchaseId, orderId,
                numberValue(event.payload().get("montoTotal")),
                stringValue(event.payload().get("moneda")), paymentState));
    }

    private static UUID requiredUuid(Object value) {
        if (value instanceof UUID uuid) {
            return uuid;
        }
        if (value instanceof String text) {
            try {
                return UUID.fromString(text);
            } catch (IllegalArgumentException ignored) {
                return null;
            }
        }
        return null;
    }

    private static Long numberValue(Object value) {
        if (value instanceof Number number) {
            return number.longValue();
        }
        return null;
    }

    private static String stringValue(Object value) {
        return value instanceof String text && !text.isBlank() ? text : null;
    }

    private record DeliveryContent(String type, UUID recipientUserId, UUID purchaseId, UUID orderId,
            Long amount, String currency, String paymentState) {
    }

    private record EmailContent(String subject, String template, Context context) {
    }
}
