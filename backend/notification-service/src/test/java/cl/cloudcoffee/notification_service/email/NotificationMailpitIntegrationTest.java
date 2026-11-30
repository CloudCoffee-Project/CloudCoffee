package cl.cloudcoffee.notification_service.email;

import cl.cloudcoffee.security.testing.ServiceJwtTests;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.web.client.RestClient;
import org.thymeleaf.TemplateEngine;
import org.thymeleaf.context.Context;

import static org.assertj.core.api.Assertions.assertThat;

@EnabledIfEnvironmentVariable(named = "MAILPIT_INTEGRATION_TEST", matches = "true")
@SpringBootTest(properties = {
        "spring.rabbitmq.listener.simple.auto-startup=false",
        "spring.mail.host=127.0.0.1",
        "spring.mail.port=1025",
        "spring.mail.properties.mail.smtp.auth=false",
        "spring.mail.properties.mail.smtp.starttls.enable=false",
        "management.health.rabbit.enabled=false",
        "management.health.mail.enabled=false",
        "management.tracing.enabled=false"
})
class NotificationMailpitIntegrationTest extends ServiceJwtTests {

    @Autowired EmailService emailService;
    @Autowired TemplateEngine templateEngine;

    @Test
    void rendersAndDeliversPurchaseEmailThroughMailpit() throws InterruptedException {
        String recipient = "mailpit-" + UUID.randomUUID() + "@cloudcoffee.test";
        String subject = "Mailpit notification test " + UUID.randomUUID();
        Context context = new Context();
        context.setVariable("compraId", UUID.randomUUID());
        context.setVariable("montoTotal", 3600);
        context.setVariable("moneda", "CLP");
        context.setVariable("notificationType", "PURCHASE_CREATED");
        context.setVariable("resultadoPago", null);
        context.setVariable("compraUrl", "https://web.cloudcoffee.test/compras/test");
        context.setVariable("appUrl", "cloudcoffee://mis-compras");

        assertThat(templateEngine.process("compra", context))
                .contains("Recibimos tu compra")
                .doesNotContain("qr", "token");
        emailService.enviarCorreo(recipient, subject, "compra", context);

        RestClient mailpit = RestClient.create("http://127.0.0.1:8025");
        long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(10);
        String messages = "";
        while (System.nanoTime() < deadline) {
            messages = mailpit.get().uri("/api/v1/messages").retrieve().body(String.class);
            if (messages != null && messages.contains(recipient) && messages.contains(subject)) {
                break;
            }
            Thread.sleep(100);
        }
        assertThat(messages).contains(recipient, subject);
    }
}
