package cl.cloudcoffee.notification_service.messaging;

import cl.cloudcoffee.notification_service.email.NotificationEmailDeliveryService;
import cl.cloudcoffee.notification_service.email.EmailService;
import cl.cloudcoffee.notification_service.history.NotificationHistoryService;
import cl.cloudcoffee.notification_service.history.CuentaAnonimizadaService;
import cl.cloudcoffee.notification_service.push.NotificationPushService;
import cl.cloudcoffee.notification_service.websocket.NotificationWebSocketPublisher;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class NotificationEmailEventRoutingTests {

    @Mock NotificationHistoryService historyService;
    @Mock EmailService emailService;
    @Mock NotificationEmailDeliveryService emailDeliveryService;
    @Mock NotificationWebSocketPublisher webSocketPublisher;
    @Mock NotificationPushService pushService;
    @Mock CuentaAnonimizadaService cuentasAnonimizadas;

    @Test
    void compraConPagoAprobadoSeEncolaSinEnviarCorreoEnElListener() {
        CloudCoffeeEvent event = event("order.pago.resultado.v1", Map.of(
                "clienteId", UUID.randomUUID().toString(),
                "compraId", UUID.randomUUID().toString(),
                "estado", "aprobado",
                "montoTotal", 3600,
                "moneda", "CLP"));
        when(historyService.wasSuccessful(event.eventId())).thenReturn(false);

        consumer().consume(event);

        verify(emailDeliveryService).enqueueOrderEvent(event);
        verify(emailService, never()).enviarCorreo(org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.any());
        verify(webSocketPublisher).publish(event);
        verify(pushService).enqueueOrderEvent(event);
        verify(historyService).registerSuccess(event);
    }

    @Test
    void fallaDelEnvioDeCorreoNoVuelveAProcesarLosOtrosCanalesAlReentregarEvento() {
        CloudCoffeeEvent event = event("order.orden.estado-cambiado.v1", Map.of(
                "clienteId", UUID.randomUUID().toString(),
                "compraId", UUID.randomUUID().toString(),
                "ordenId", UUID.randomUUID().toString(),
                "estado", "listo_para_retiro"));
        when(historyService.wasSuccessful(event.eventId())).thenReturn(false, true);

        consumer().consume(event);
        consumer().consume(event);

        verify(emailDeliveryService).enqueueOrderEvent(event);
        verify(webSocketPublisher).publish(event);
        verify(pushService).enqueueOrderEvent(event);
        verify(historyService).registerSuccess(event);
    }

    @Test
    void pagoPendienteNoGeneraCorreoDeCompra() {
        CloudCoffeeEvent event = event("order.pago.resultado.v1", Map.of(
                "clienteId", UUID.randomUUID().toString(),
                "compraId", UUID.randomUUID().toString(),
                "estado", "pendiente"));
        when(historyService.wasSuccessful(event.eventId())).thenReturn(false);

        consumer().consume(event);

        verify(emailDeliveryService).enqueueOrderEvent(event);
        verify(webSocketPublisher).publish(event);
        verify(pushService).enqueueOrderEvent(event);
    }

    @Test
    void ordenListaYEntregadaSeEncolanParaEmailPorSusEventosCanonicos() {
        CloudCoffeeEvent ready = event("order.orden.estado-cambiado.v1", Map.of(
                "clienteId", UUID.randomUUID().toString(),
                "compraId", UUID.randomUUID().toString(),
                "ordenId", UUID.randomUUID().toString(),
                "estado", "listo_para_retiro"));
        CloudCoffeeEvent delivered = event("order.orden.entregada.v1", Map.of(
                "clienteId", UUID.randomUUID().toString(),
                "compraId", UUID.randomUUID().toString(),
                "ordenId", UUID.randomUUID().toString()));
        when(historyService.wasSuccessful(ready.eventId())).thenReturn(false);
        when(historyService.wasSuccessful(delivered.eventId())).thenReturn(false);

        consumer().consume(ready);
        consumer().consume(delivered);

        verify(emailDeliveryService).enqueueOrderEvent(ready);
        verify(emailDeliveryService).enqueueOrderEvent(delivered);
    }

    private NotificationEventConsumer consumer() {
        return new NotificationEventConsumer(historyService, emailService, emailDeliveryService,
                webSocketPublisher, pushService, cuentasAnonimizadas);
    }

    private static CloudCoffeeEvent event(String eventType, Map<String, Object> payload) {
        return new CloudCoffeeEvent(UUID.randomUUID(), Instant.now(), "trace-email-routing", eventType, payload);
    }
}
