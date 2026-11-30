package cl.cloudcoffee.notification_service.email;

import cl.cloudcoffee.security.testing.ServiceJwtTests;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.thymeleaf.context.Context;

@EnabledIfEnvironmentVariable(named = "SMTP_EXTERNAL_INTEGRATION_TEST", matches = "true")
@ActiveProfiles("smtp-external")
@SpringBootTest(properties = {
        "spring.rabbitmq.listener.simple.auto-startup=false",
        "management.health.rabbit.enabled=false",
        "management.health.mail.enabled=false",
        "management.tracing.enabled=false"
})
class ExternalSmtpDeliveryIntegrationTest extends ServiceJwtTests {

    @Autowired EmailService emailService;

    @Value("${SMTP_TEST_RECIPIENT:}")
    String testRecipient;

    @Test
    void deliversSyntheticPurchaseEmailToConfiguredExternalTestMailbox() {
        if (testRecipient == null || testRecipient.isBlank()) {
            throw new IllegalStateException("SMTP_TEST_RECIPIENT es obligatorio para la prueba SMTP externa.");
        }
        Context context = new Context();
        context.setVariable("compraId", UUID.randomUUID());
        context.setVariable("montoTotal", 1);
        context.setVariable("moneda", "CLP");
        context.setVariable("notificationType", "PURCHASE_CREATED");
        context.setVariable("resultadoPago", null);
        context.setVariable("compraUrl", "https://web.cloudcoffee.example/compras/test");
        context.setVariable("appUrl", "cloudcoffee://mis-compras");

        emailService.enviarCorreo(testRecipient,
                "Prueba SMTP externa CloudCoffee " + UUID.randomUUID(), "compra", context);
    }
}
