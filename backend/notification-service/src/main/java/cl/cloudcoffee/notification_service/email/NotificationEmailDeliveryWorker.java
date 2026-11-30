package cl.cloudcoffee.notification_service.email;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
public class NotificationEmailDeliveryWorker {

    private final NotificationEmailDeliveryService deliveryService;

    public NotificationEmailDeliveryWorker(NotificationEmailDeliveryService deliveryService) {
        this.deliveryService = deliveryService;
    }

    @Scheduled(fixedDelayString = "${app.email.dispatch-ms:5000}")
    public void dispatch() {
        deliveryService.processPending();
    }
}
