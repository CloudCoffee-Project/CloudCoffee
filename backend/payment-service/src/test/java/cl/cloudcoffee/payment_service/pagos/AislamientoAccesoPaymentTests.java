package cl.cloudcoffee.payment_service.pagos;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.nimbusds.jose.JWSAlgorithm;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * INT2-59: aislamiento de Payment. El webhook se autentica solo con la firma del proveedor (un JWT o el token
 * de servicio no la reemplazan) y las preferencias internas solo con el token entre servicios (ningún rol de
 * usuario las alcanza). Reutiliza la configuración y los controlados de {@link PagosIntegrationTests}; los
 * casos de firma y de contrato siguen en esa suite.
 */
@SpringBootTest(properties = {
        "management.health.rabbit.enabled=false",
        "management.tracing.export.zipkin.enabled=false",
        "cloudcoffee.payment.provider=mercadopago_sandbox",
        "cloudcoffee.payment.access-token=APP_USR-test-token",
        "cloudcoffee.payment.checkout-mode=test-user",
        "cloudcoffee.payment.web-return-url=https://app.cloudcoffee.test/pagos/retorno",
        "cloudcoffee.payment.mobile-return-url=https://app.cloudcoffee.test/m/pagos/retorno",
        "cloudcoffee.payment.webhook-secret=" + PagosIntegrationTests.SECRETO,
        "cloudcoffee.payment.webhook-public-url=https://api.cloudcoffee.test/v1/payments/webhooks/mercadopago",
        "cloudcoffee.payment.signature-tolerance=PT5M",
        "cloudcoffee.payment.processing.enabled=false"})
@AutoConfigureMockMvc
@Import(PagosIntegrationTests.Controlados.class)
class AislamientoAccesoPaymentTests extends JwtTestSupport {

    static final String PREFERENCIAS = "/internal/servicios/payments/preferencias";
    static final List<String> ROLES = List.of("CLIENTE", "CAJERO", "ADMIN_CAFETERIA", "SUPER_ADMIN");

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired PagosIntegrationTests.Reloj reloj;

    @BeforeEach
    @AfterEach
    void sinFilas() {
        // En CI (PostgreSQL) los contextos comparten la base: no dejar filas para otras clases.
        for (String tabla : List.of("payment_outbox", "payment_inbox", "payment_anomaly", "provider_payment",
                "payment_preference", "payment_intent")) {
            jdbc.update("DELETE FROM " + tabla);
        }
        reloj.ahora = PagosIntegrationTests.INICIO;
    }

    @Test
    void elWebhookSoloSeAutenticaConLaFirmaDelProveedor() throws Exception {
        String cuerpo = PagosIntegrationTests.cuerpo("\"n-1\"", "123");
        // Ningún JWT, por privilegiado que sea, ni el token interno reemplazan la firma.
        for (String rol : ROLES) {
            mvc.perform(webhook(null).header("Authorization", bearer(rol)).content(cuerpo))
                    .andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("FIRMA_INVALIDA"));
        }
        mvc.perform(webhook(null).header("X-Internal-Service-Token", INTERNAL_TOKEN).content(cuerpo))
                .andExpect(status().isUnauthorized());
        mvc.perform(webhook(null).content(cuerpo)).andExpect(status().isUnauthorized());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM payment_inbox", Integer.class)).isZero();

        // Con la firma válida se acepta sin ninguna otra credencial.
        mvc.perform(webhook(firma("123", "req-1")).header("x-request-id", "req-1").content(cuerpo))
                .andExpect(status().isAccepted());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM payment_inbox", Integer.class)).isEqualTo(1);
    }

    @Test
    void soloElPostDelWebhookEsPublico() throws Exception {
        for (HttpMethod metodo : List.of(HttpMethod.GET, HttpMethod.PUT, HttpMethod.DELETE)) {
            mvc.perform(request(metodo, "/payments/webhooks/mercadopago")).andExpect(status().isUnauthorized());
        }
        for (String path : List.of("/payments/webhooks/otro", "/payments", "/payments/" + UUID.randomUUID())) {
            mvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content("{}"))
                    .andExpect(status().isUnauthorized());
        }
    }

    @ParameterizedTest(name = "JWT {0} no alcanza rutas de Payment")
    @ValueSource(strings = {"malformed", "expired", "wrong-key", "tampered", "hmac", "invalid-role"})
    void jwtInvalidoEsRechazado(String tipo) throws Exception {
        mvc.perform(get(PREFERENCIAS + "/" + UUID.randomUUID()).header("Authorization", "Bearer " + invalidToken(tipo)))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/payments/" + UUID.randomUUID()).header("Authorization", "Bearer " + invalidToken(tipo)))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void preferenciasInternasSoloConTokenDeServicio() throws Exception {
        String compra = UUID.randomUUID().toString();
        for (String rol : ROLES) {
            mvc.perform(post(PREFERENCIAS).header("Authorization", bearer(rol)).header("Idempotency-Key", UUID.randomUUID())
                    .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isForbidden());
            mvc.perform(get(PREFERENCIAS + "/" + compra).header("Authorization", bearer(rol)))
                    .andExpect(status().isForbidden());
        }
        mvc.perform(get(PREFERENCIAS + "/" + compra)).andExpect(status().isUnauthorized());
        mvc.perform(get(PREFERENCIAS + "/" + compra).header("X-Internal-Service-Token", INTERNAL_TOKEN + "x"))
                .andExpect(status().isUnauthorized());
        // Con el token de servicio se llega a la operación: la compra no tiene preferencia.
        mvc.perform(get(PREFERENCIAS + "/" + compra).header("X-Internal-Service-Token", INTERNAL_TOKEN))
                .andExpect(status().isNotFound());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM payment_intent", Integer.class)).isZero();
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder webhook(String firma) {
        var builder = post(PagosIntegrationTests.WEBHOOK + "?data.id=123&type=payment")
                .contentType(MediaType.APPLICATION_JSON);
        if (firma != null) builder.header("x-signature", firma);
        return builder;
    }

    private String firma(String dataId, String requestId) {
        String ts = String.valueOf(reloj.ahora.toEpochMilli());
        return "ts=" + ts + ",v1=" + FirmaWebhook.hmac(PagosIntegrationTests.SECRETO,
                FirmaWebhook.manifiesto(dataId, requestId, ts));
    }

    private static String bearer(String rol) {
        return "Bearer " + sign(claims().subject(UUID.randomUUID().toString()).claim("role", rol).build(),
                KEYS, JWSAlgorithm.RS256);
    }
}
