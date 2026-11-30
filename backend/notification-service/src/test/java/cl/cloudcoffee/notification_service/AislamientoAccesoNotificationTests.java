package cl.cloudcoffee.notification_service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;

import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.nimbusds.jose.JWSAlgorithm;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * INT2-59: aislamiento de las rutas HTTP de Notification. El dispositivo pertenece al {@code sub} autenticado
 * de cualquier rol; el historial global es solo de SUPER_ADMIN y ninguna variante de la ruta de dispositivo lo
 * abre. Misma configuración que {@link DeviceTokenIntegrationTests} (mismo contexto); la propiedad de cada
 * token y la suscripción WebSocket siguen en sus suites.
 */
@SpringBootTest(properties = {
        "management.tracing.enabled=false",
        "spring.rabbitmq.listener.simple.auto-startup=false",
        "management.health.rabbit.enabled=false",
        "management.health.mail.enabled=false",
        "spring.datasource.url=jdbc:h2:mem:notification-device-tokens;MODE=PostgreSQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password="
})
@AutoConfigureMockMvc
class AislamientoAccesoNotificationTests extends JwtTestSupport {

    static final List<String> ROLES = List.of("CLIENTE", "CAJERO", "ADMIN_CAFETERIA", "SUPER_ADMIN");

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    @ParameterizedTest(name = "JWT {0} rechazado en dispositivo e historial")
    @ValueSource(strings = {"malformed", "expired", "wrong-key", "wrong-algorithm", "missing-exp", "missing-sub",
            "missing-role", "invalid-role", "future", "tampered", "hmac", "cafeteria-on-client", "cafeteria-not-uuid"})
    void jwtInvalidoOVencidoEsRechazado(String tipo) throws Exception {
        String token = "Bearer " + invalidToken(tipo);
        assertThat(estado(HttpMethod.POST, "/notifications/device-token", token, dispositivo())).isEqualTo(401);
        assertThat(estado(HttpMethod.DELETE, "/notifications/device-token", token, dispositivo())).isEqualTo(401);
        assertThat(estado(HttpMethod.GET, "/notifications", token, null)).isEqualTo(401);
    }

    @Test
    void sinJwtOConTokenDeServicioNoSeAbrenDispositivoNiHistorial() throws Exception {
        for (String path : List.of("/notifications", "/notifications/device-token")) {
            for (HttpMethod metodo : List.of(HttpMethod.GET, HttpMethod.POST, HttpMethod.DELETE)) {
                assertThat(estado(metodo, path, null, dispositivo())).as(metodo + " " + path).isEqualTo(401);
                var conServicio = request(metodo, path).header("X-Internal-Service-Token", INTERNAL_TOKEN)
                        .contentType(MediaType.APPLICATION_JSON).content(dispositivo());
                assertThat(mvc.perform(conServicio).andReturn().getResponse().getStatus()).as(metodo + " " + path)
                        .isEqualTo(401);
            }
        }
    }

    @Test
    void todoRolRegistraSuDispositivoPeroSoloElSuperadministradorVeElHistorial() throws Exception {
        for (String rol : ROLES) {
            UUID usuario = UUID.randomUUID();
            String token = bearer(usuario, rol);
            String cuerpo = dispositivo();
            assertThat(estado(HttpMethod.POST, "/notifications/device-token", token, cuerpo)).as(rol).isEqualTo(204);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM notification_device_token WHERE user_id=?",
                    Integer.class, usuario)).isEqualTo(1);
            assertThat(estado(HttpMethod.DELETE, "/notifications/device-token", token, cuerpo)).as(rol).isEqualTo(204);

            MvcResult historial = perform(HttpMethod.GET, "/notifications", token, null);
            if (rol.equals("SUPER_ADMIN")) {
                assertThat(historial.getResponse().getStatus()).isEqualTo(200);
            } else {
                assertThat(historial.getResponse().getStatus()).as(rol).isEqualTo(403);
            }
        }
    }

    @Test
    void lasRutasDeDispositivoNoAbrenElHistorialGlobal() throws Exception {
        for (String rol : List.of("CLIENTE", "CAJERO", "ADMIN_CAFETERIA")) {
            String token = bearer(UUID.randomUUID(), rol);
            for (String path : List.of("/notifications/device-token", "/notifications/device-token?page=0&size=100",
                    "/notifications/device-token/" + UUID.randomUUID(), "/notifications/" + UUID.randomUUID(),
                    "/notifications?userId=" + UUID.randomUUID())) {
                MvcResult respuesta = perform(HttpMethod.GET, path, token, null);
                assertThat(respuesta.getResponse().getStatus()).as(rol + " GET " + path).isEqualTo(403);
                assertThat(respuesta.getResponse().getContentAsString()).doesNotContain("\"content\"");
            }
            // Otros métodos sobre el historial tampoco quedan abiertos al personal ni al comprador.
            for (HttpMethod metodo : List.of(HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE)) {
                assertThat(estado(metodo, "/notifications", token, "{}")).as(rol + " " + metodo).isEqualTo(403);
            }
        }
        // Incluso el superadministrador recibe solo el historial por su ruta, nunca por la del dispositivo.
        MvcResult dispositivo = perform(HttpMethod.GET, "/notifications/device-token",
                bearer(UUID.randomUUID(), "SUPER_ADMIN"), null);
        assertThat(dispositivo.getResponse().getStatus()).isNotEqualTo(200);
        assertThat(dispositivo.getResponse().getContentAsString()).doesNotContain("\"content\"");
    }

    private int estado(HttpMethod metodo, String path, String token, String cuerpo) throws Exception {
        return perform(metodo, path, token, cuerpo).getResponse().getStatus();
    }

    private MvcResult perform(HttpMethod metodo, String path, String token, String cuerpo) throws Exception {
        var builder = request(metodo, path);
        if (token != null) builder.header(HttpHeaders.AUTHORIZATION, token);
        if (cuerpo != null) builder.contentType(MediaType.APPLICATION_JSON).content(cuerpo);
        return mvc.perform(builder).andReturn();
    }

    private static String dispositivo() {
        return "{\"token\":\"fcm-" + UUID.randomUUID() + "\",\"plataforma\":\"android\"}";
    }

    private static String bearer(UUID usuario, String rol) {
        return "Bearer " + sign(claims().subject(usuario.toString()).claim("role", rol).build(), KEYS, JWSAlgorithm.RS256);
    }
}
