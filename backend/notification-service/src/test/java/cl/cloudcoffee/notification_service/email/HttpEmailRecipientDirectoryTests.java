package cl.cloudcoffee.notification_service.email;

import cl.cloudcoffee.security.InternalServiceAuthenticationFilter;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class HttpEmailRecipientDirectoryTests {

    private static final String TOKEN = "notification-recipient-internal-test-token";
    private static final UUID USER_ID = UUID.randomUUID();

    private HttpServer server;
    private AtomicReference<String> receivedToken;
    private AtomicReference<String> receivedPath;
    private AtomicReference<Integer> responseStatus;

    @BeforeEach
    void startServer() throws IOException {
        receivedToken = new AtomicReference<>();
        receivedPath = new AtomicReference<>();
        responseStatus = new AtomicReference<>(200);
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            receivedToken.set(exchange.getRequestHeaders()
                    .getFirst(InternalServiceAuthenticationFilter.HEADER));
            receivedPath.set(exchange.getRequestURI().getPath());
            int status = responseStatus.get();
            byte[] body = ("{\"usuarioId\":\"" + USER_ID + "\",\"email\":\"buyer@cloudcoffee.test\"}")
                    .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, status == 200 ? body.length : -1);
            if (status == 200) {
                try (var output = exchange.getResponseBody()) {
                    output.write(body);
                }
            } else {
                exchange.close();
            }
        });
        server.start();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    @Test
    void requestsOnlyTheInternalAuthRecipientWithTheServiceToken() {
        EmailRecipientDirectory directory = directory(TOKEN);

        Optional<String> email = directory.verifiedClientEmail(USER_ID);

        assertThat(email).contains("buyer@cloudcoffee.test");
        assertThat(receivedToken.get()).isEqualTo(TOKEN);
        assertThat(receivedPath.get())
                .isEqualTo("/internal/servicios/destinatarios-correo/" + USER_ID);
    }

    @Test
    void mapsMissingAuthorizedRecipientToEmpty() {
        responseStatus.set(404);
        EmailRecipientDirectory directory = directory(TOKEN);

        assertThat(directory.verifiedClientEmail(USER_ID)).isEmpty();
        assertThat(receivedToken.get()).isEqualTo(TOKEN);
    }

    @Test
    void failsClosedWhenInternalServiceTokenIsMissing() {
        EmailRecipientDirectory directory = directory("");

        assertThatThrownBy(() -> directory.verifiedClientEmail(USER_ID))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("cloudcoffee.internal.token");
        assertThat(receivedToken.get()).isNull();
    }

    private HttpEmailRecipientDirectory directory(String token) {
        return new HttpEmailRecipientDirectory("http://127.0.0.1:" + server.getAddress().getPort(), token);
    }
}
