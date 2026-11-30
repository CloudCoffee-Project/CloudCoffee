package cl.cloudcoffee.notification_service.email;

import cl.cloudcoffee.security.InternalServiceAuthenticationFilter;
import java.time.Duration;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

@Component
public class HttpEmailRecipientDirectory implements EmailRecipientDirectory {

    private static final String RECIPIENT_ROUTE = "/internal/servicios/destinatarios-correo/{usuarioId}";

    private final RestClient restClient;
    private final String internalServiceToken;

    public HttpEmailRecipientDirectory(
            @Value("${cloudcoffee.auth.url:${AUTH_SERVICE_URL:http://localhost:18081}}") String authServiceUrl,
            @Value("${cloudcoffee.internal.token:${INTERNAL_SERVICE_TOKEN:}}") String internalServiceToken
    ) {
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(Duration.ofSeconds(2));
        requestFactory.setReadTimeout(Duration.ofSeconds(2));
        this.restClient = RestClient.builder().baseUrl(authServiceUrl).requestFactory(requestFactory).build();
        this.internalServiceToken = internalServiceToken;
    }

    @Override
    public Optional<String> verifiedClientEmail(UUID userId) {
        if (internalServiceToken == null || internalServiceToken.length() < 32) {
            throw new IllegalStateException("Falta configurar cloudcoffee.internal.token para consultar Auth.");
        }
        try {
            EmailRecipientResponse response = restClient.get()
                    .uri(RECIPIENT_ROUTE, userId)
                    .header(InternalServiceAuthenticationFilter.HEADER, internalServiceToken)
                    .retrieve()
                    .body(EmailRecipientResponse.class);
            String address = response == null ? null : response.email();
            if (address == null || address.isBlank()) {
                throw new IllegalStateException("Auth respondió sin un correo autorizado.");
            }
            return Optional.of(address);
        } catch (HttpClientErrorException exception) {
            if (exception.getStatusCode().isSameCodeAs(HttpStatus.NOT_FOUND)) {
                return Optional.empty();
            }
            throw new IllegalStateException("Auth rechazó la consulta del destinatario: "
                    + exception.getStatusCode(), exception);
        } catch (RestClientException exception) {
            throw new IllegalStateException("No se pudo consultar el destinatario en Auth.", exception);
        }
    }

}
