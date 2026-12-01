package cl.cloudcoffee.notification_service.email;

import cl.cloudcoffee.notification_service.messaging.CloudCoffeeEvent;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.thymeleaf.TemplateEngine;
import org.thymeleaf.context.Context;
import org.thymeleaf.templatemode.TemplateMode;
import org.thymeleaf.spring6.SpringTemplateEngine;
import org.thymeleaf.templateresolver.ClassLoaderTemplateResolver;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class NotificationEmailDeliveryServiceTests {

    @Mock NotificationEmailDeliveryRepository deliveries;
    @Mock EmailRecipientDirectory recipients;
    @Mock EmailService emailService;

    private NotificationEmailDeliveryService service;

    @BeforeEach
    void setUp() {
        service = new NotificationEmailDeliveryService(deliveries, recipients, emailService,
                "https://web.cloudcoffee.test", "cloudcoffee://", 0);
    }

    @Test
    void enqueuesOnlyFinalPaymentAndPickupEventsOncePerEmailChannel() {
        UUID purchaseId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();
        CloudCoffeeEvent approved = event("order.pago.resultado.v1", Map.of(
                "clienteId", clientId.toString(), "compraId", purchaseId.toString(),
                "estado", "aprobado", "montoTotal", 3600, "moneda", "CLP"));
        CloudCoffeeEvent created = event("order.compra.creada.v1", Map.of(
                "clienteId", clientId.toString(), "compraId", purchaseId.toString(),
                "estado", "pendiente_pago"));
        CloudCoffeeEvent pending = event("order.pago.resultado.v1", Map.of(
                "clienteId", clientId.toString(), "compraId", purchaseId.toString(), "estado", "pendiente"));
        when(deliveries.existsByEventIdAndChannel(approved.eventId(), "EMAIL")).thenReturn(false, true);
        when(deliveries.existsByEventIdAndChannel(created.eventId(), "EMAIL")).thenReturn(false);

        service.enqueueOrderEvent(approved);
        service.enqueueOrderEvent(approved);
        service.enqueueOrderEvent(created);
        service.enqueueOrderEvent(pending);

        ArgumentCaptor<NotificationEmailDelivery> delivery =
                ArgumentCaptor.forClass(NotificationEmailDelivery.class);
        verify(deliveries, org.mockito.Mockito.times(2)).save(delivery.capture());
        assertThat(delivery.getValue().getRecipientUserId()).isEqualTo(clientId);
        assertThat(delivery.getValue().getPurchaseId()).isEqualTo(purchaseId);
        assertThat(delivery.getAllValues()).extracting(NotificationEmailDelivery::getNotificationType)
                .containsExactly("PURCHASE_PAID", "PURCHASE_CREATED");
    }

    @Test
    void resolvesAuthorizedRecipientAndSendsSafeWebAndMobileLinks() {
        UUID purchaseId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();
        NotificationEmailDelivery delivery = delivery("ORDER_READY", clientId, purchaseId, orderId, null);
        when(deliveries.lockDueDeliveries(any(Instant.class), any())).thenReturn(List.of(delivery));
        when(recipients.verifiedClientEmail(clientId)).thenReturn(Optional.of("verified@cloudcoffee.test"));

        service.processPending();

        ArgumentCaptor<Context> context = ArgumentCaptor.forClass(Context.class);
        verify(emailService).enviarCorreo(eq("verified@cloudcoffee.test"),
                eq("Tu orden está lista para retirar - CloudCoffee"), eq("orden-lista"), context.capture());
        TemplateEngine engine = templateEngine();
        String html = engine.process("orden-lista", context.getValue());
        assertThat(html).contains("https://web.cloudcoffee.test/compras/" + purchaseId,
                "cloudcoffee://orden/" + orderId)
                .doesNotContain("qr", "codigo", "token");
        assertThat(delivery.getStatus()).isEqualTo("SENT");
    }

    @Test
    void deliveredEmailLinksToOrderWithoutEmbeddingRetirementCredentials() {
        UUID purchaseId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();
        NotificationEmailDelivery delivery = delivery("ORDER_DELIVERED", clientId, purchaseId, orderId, null);
        when(deliveries.lockDueDeliveries(any(Instant.class), any())).thenReturn(List.of(delivery));
        when(recipients.verifiedClientEmail(clientId)).thenReturn(Optional.of("verified@cloudcoffee.test"));

        service.processPending();

        ArgumentCaptor<Context> context = ArgumentCaptor.forClass(Context.class);
        verify(emailService).enviarCorreo(eq("verified@cloudcoffee.test"),
                eq("Retiro completado - CloudCoffee"), eq("orden-entregada"), context.capture());
        String html = templateEngine().process("orden-entregada", context.getValue());
        assertThat(html).contains("Retiro completado", "cloudcoffee://orden/" + orderId)
                .doesNotContain("qr", "codigo", "token");
        assertThat(delivery.getStatus()).isEqualTo("SENT");
    }

    @Test
    void retriesTemporarySmtpFailureAndRecoversWithoutAnotherChannelAttempt() {
        UUID clientId = UUID.randomUUID();
        NotificationEmailDelivery delivery = delivery("PURCHASE_PAID", clientId,
                UUID.randomUUID(), null, "aprobado");
        when(deliveries.lockDueDeliveries(any(Instant.class), any())).thenReturn(List.of(delivery));
        when(recipients.verifiedClientEmail(clientId)).thenReturn(Optional.of("verified@cloudcoffee.test"));
        doThrow(new IllegalStateException("smtp unavailable")).doNothing()
                .when(emailService).enviarCorreo(anyString(), anyString(), anyString(), any(Context.class));

        service.processPending();
        assertThat(delivery.getStatus()).isEqualTo("PENDING");
        service.processPending();

        assertThat(delivery.getStatus()).isEqualTo("SENT");
        verify(emailService, org.mockito.Mockito.times(2))
                .enviarCorreo(anyString(), anyString(), anyString(), any(Context.class));
    }

    @Test
    void movesRepeatedSmtpFailureToDurableDeadLetterState() {
        UUID clientId = UUID.randomUUID();
        NotificationEmailDelivery delivery = delivery("PURCHASE_REJECTED", clientId,
                UUID.randomUUID(), null, "rechazado");
        when(deliveries.lockDueDeliveries(any(Instant.class), any())).thenReturn(List.of(delivery));
        when(recipients.verifiedClientEmail(clientId)).thenReturn(Optional.of("verified@cloudcoffee.test"));
        doThrow(new IllegalStateException("smtp rejected secret-value"))
                .when(emailService).enviarCorreo(anyString(), anyString(), anyString(), any(Context.class));

        service.processPending();
        service.processPending();
        service.processPending();

        assertThat(delivery.getStatus()).isEqualTo("DEAD");
        assertThat(delivery.getAttemptCount()).isEqualTo(3);
        assertThat(delivery.getLastError()).isEqualTo("IllegalStateException")
                .doesNotContain("secret-value");
    }

    @Test
    void unavailableRecipientIsDeadLetteredWithoutSendingToAnEventSuppliedAddress() {
        UUID clientId = UUID.randomUUID();
        NotificationEmailDelivery delivery = delivery("PURCHASE_PAID", clientId,
                UUID.randomUUID(), null, "aprobado");
        when(deliveries.lockDueDeliveries(any(Instant.class), any())).thenReturn(List.of(delivery));
        when(recipients.verifiedClientEmail(clientId)).thenReturn(Optional.empty());

        service.processPending();

        assertThat(delivery.getStatus()).isEqualTo("DEAD");
        verify(emailService, never()).enviarCorreo(anyString(), anyString(), anyString(), any());
    }

    private static NotificationEmailDelivery delivery(
            String type, UUID clientId, UUID purchaseId, UUID orderId, String paymentState
    ) {
        return new NotificationEmailDelivery(UUID.randomUUID(), UUID.randomUUID(),
                "order.pago.resultado.v1", type, clientId, purchaseId, orderId, 3600L, "CLP",
                paymentState, Instant.now().minusSeconds(1));
    }

    private static CloudCoffeeEvent event(String type, Map<String, Object> payload) {
        return new CloudCoffeeEvent(UUID.randomUUID(), Instant.now(), "trace-email-service", type, payload);
    }

    private static TemplateEngine templateEngine() {
        ClassLoaderTemplateResolver resolver = new ClassLoaderTemplateResolver();
        resolver.setPrefix("templates/");
        resolver.setSuffix(".html");
        resolver.setTemplateMode(TemplateMode.HTML);
        resolver.setCacheable(false);
        SpringTemplateEngine engine = new SpringTemplateEngine();
        engine.setTemplateResolver(resolver);
        return engine;
    }
}
