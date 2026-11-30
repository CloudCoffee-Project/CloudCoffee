package cl.cloudcoffee.order_service.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import cl.cloudcoffee.order_service.messaging.OrderEventJournal;
import cl.cloudcoffee.security.AsignacionNoVerificableException;
import cl.cloudcoffee.security.AsignacionesCafeteria;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.nimbusds.jose.JWSAlgorithm;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;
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
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.json.JsonMapper;

/**
 * INT2-59: matriz de aislamiento de Order. Cruza todas las rutas públicas con JWT inválido, rol incorrecto,
 * otro comprador, otra cafetería, asignación ausente/revocada y token de servicio. Reutiliza los fixtures de
 * {@link RetiroIntegrationTests} (mismo contexto de Spring); el detalle de cada operación queda en su suite.
 */
@SpringBootTest(properties = {"management.tracing.enabled=false", "cloudcoffee.creation.recovery-enabled=false",
        "cloudcoffee.revision.recovery-enabled=false",
        "cloudcoffee.retiro.encryption-key=" + CredencialesRetiroTest.KEY})
@AutoConfigureMockMvc
@Import(ResultadoPagoIntegrationTests.Config.class)
class AislamientoAccesoOrderTests extends JwtTestSupport {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired JsonMapper json;
    @Autowired ConsultaComprasService consultas;
    @Autowired ResultadoPagoIntegrationTests.CatalogFake catalog;
    @MockitoBean AsignacionesCafeteria asignaciones;
    @MockitoBean Clock clock;
    @MockitoSpyBean OrderEventJournal events;

    static final Instant AHORA = Instant.parse("2026-11-23T16:00:00Z");
    final UUID comprador = UUID.randomUUID();
    final UUID otroComprador = UUID.randomUUID();
    final UUID cajero = UUID.randomUUID();
    final UUID cajeroNorte = UUID.randomUUID();
    final UUID cajeroSinAsignacion = UUID.randomUUID();
    final UUID admin = UUID.randomUUID();
    final UUID adminNorte = UUID.randomUUID();
    final UUID superAdmin = UUID.randomUUID();
    final UUID central = UUID.randomUUID();
    final UUID norte = UUID.randomUUID();
    UUID compra;
    UUID orden;
    String codigo;

    @BeforeEach
    void compraListaParaRetiro() throws Exception {
        when(clock.instant()).thenReturn(AHORA);
        when(clock.getZone()).thenReturn(ZoneOffset.UTC);
        when(asignaciones.cafeteriaDe(any())).thenReturn(Optional.empty());
        when(asignaciones.cafeteriaDe(cajero)).thenReturn(Optional.of(central));
        when(asignaciones.cafeteriaDe(admin)).thenReturn(Optional.of(central));
        when(asignaciones.cafeteriaDe(cajeroNorte)).thenReturn(Optional.of(norte));
        when(asignaciones.cafeteriaDe(adminNorte)).thenReturn(Optional.of(norte));
        catalog.reset();
        UUID oferta = catalog.oferta(UUID.randomUUID(), central, 1800, 10);
        String solicitud = json.writeValueAsString(Map.of("items", List.of(Map.of("ofertaId", oferta, "cantidad", 1))));
        var creada = mvc.perform(post("/compras").header("Authorization", bearer(comprador, "CLIENTE"))
                .header("Idempotency-Key", UUID.randomUUID()).contentType(MediaType.APPLICATION_JSON).content(solicitud))
                .andExpect(status().isCreated()).andReturn();
        compra = UUID.fromString(json.readTree(creada.getResponse().getContentAsString()).path("compraId").asString());
        mvc.perform(post("/compras/" + compra + "/pago").header("Authorization", bearer(comprador, "CLIENTE"))
                .header("Idempotency-Key", UUID.randomUUID()).contentType(MediaType.APPLICATION_JSON)
                .content("{\"escenario\":\"aprobar\"}")).andExpect(status().isCreated());
        orden = consultas.compra(comprador, compra).ordenes().getFirst().ordenId();
        mvc.perform(post("/orders/" + orden + "/listo").header("Authorization", bearer(cajero, "CAJERO"))
                .header("Idempotency-Key", UUID.randomUUID())).andExpect(status().isOk());
        codigo = json.readTree(perform(HttpMethod.GET, "/orders/" + orden + "/qr", bearer(comprador, "CLIENTE"), null)
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).path("codigo").asString();
    }

    /** Todas las rutas autenticadas de Order con un cuerpo válido cuando lo requieren. */
    private List<Ruta> rutas() {
        String codigoJson = "{\"codigo\":\"" + codigo + "\"}";
        return List.of(
                new Ruta(HttpMethod.POST, "/compras", "{\"items\":[]}"),
                new Ruta(HttpMethod.GET, "/compras", null),
                new Ruta(HttpMethod.GET, "/compras/" + compra, null),
                new Ruta(HttpMethod.POST, "/compras/" + compra + "/confirmar", null),
                new Ruta(HttpMethod.POST, "/compras/" + compra + "/cancelar", null),
                new Ruta(HttpMethod.POST, "/compras/" + compra + "/pago", "{\"escenario\":\"aprobar\"}"),
                new Ruta(HttpMethod.GET, "/compras/" + compra + "/pago", null),
                new Ruta(HttpMethod.GET, "/orders", null),
                new Ruta(HttpMethod.GET, "/orders/" + orden, null),
                new Ruta(HttpMethod.POST, "/orders/" + orden + "/confirmar", null),
                new Ruta(HttpMethod.POST, "/orders/" + orden + "/cancelar", null),
                new Ruta(HttpMethod.GET, "/orders/" + orden + "/boleta", null),
                new Ruta(HttpMethod.POST, "/orders/" + orden + "/listo", null),
                new Ruta(HttpMethod.GET, "/orders/" + orden + "/qr", null),
                new Ruta(HttpMethod.POST, "/orders/validar-retiro", codigoJson),
                new Ruta(HttpMethod.POST, "/orders/" + orden + "/entregar", codigoJson),
                new Ruta(HttpMethod.GET, "/orders/ventas", null),
                new Ruta(HttpMethod.GET, "/orders/ventas/resumen", null),
                new Ruta(HttpMethod.GET, "/orders/ventas/" + orden, null));
    }

    record Ruta(HttpMethod metodo, String path, String cuerpo) {
        @Override public String toString() { return metodo + " " + path; }
    }

    @ParameterizedTest(name = "JWT {0} rechazado en todas las rutas")
    @ValueSource(strings = {"malformed", "expired", "wrong-key", "wrong-algorithm", "missing-exp", "missing-sub",
            "missing-role", "invalid-role", "future", "tampered", "hmac", "cafeteria-on-client", "cafeteria-not-uuid"})
    void jwtInvalidoOVencidoEsRechazado(String tipo) throws Exception {
        for (Ruta ruta : rutas()) {
            assertThat(estado(ruta, "Bearer " + invalidToken(tipo))).as(ruta.toString()).isEqualTo(401);
        }
        assertSinCambios();
    }

    @Test
    void sinJwtOConTokenDeServicioNingunaRutaPublicaSeAbre() throws Exception {
        for (Ruta ruta : rutas()) {
            assertThat(estado(ruta, null)).as(ruta.toString()).isEqualTo(401);
            var conServicio = builder(ruta, null).header("X-Internal-Service-Token", INTERNAL_TOKEN);
            assertThat(mvc.perform(conServicio).andReturn().getResponse().getStatus()).as(ruta.toString()).isEqualTo(401);
        }
        assertSinCambios();
    }

    @Test
    void cadaRolSoloAlcanzaSusRutasYElSuperadministradorNoHeredaPermisosDePersonal() throws Exception {
        var permitidas = Map.of(
                "CLIENTE", List.of("/compras", "/orders/" + orden, "/boleta", "/pago", "/qr"),
                "CAJERO", List.of("GET /orders", "/listo", "/qr", "/validar-retiro", "/entregar"),
                "ADMIN_CAFETERIA", List.of("/orders/ventas"),
                "SUPER_ADMIN", List.<String>of());
        var actores = Map.of("CLIENTE", comprador, "CAJERO", cajero, "ADMIN_CAFETERIA", admin, "SUPER_ADMIN", superAdmin);
        for (var entrada : actores.entrySet()) {
            String rol = entrada.getKey();
            for (Ruta ruta : rutas()) {
                boolean permitida = permitidas.get(rol).stream().anyMatch(p -> p.startsWith("GET ")
                        ? (ruta.metodo() + " " + ruta.path()).equals(p) : ruta.path().contains(p))
                        && !(rol.equals("CLIENTE") && ruta.path().startsWith("/orders/ventas"))
                        && !(rol.equals("CLIENTE") && ruta.path().startsWith("/orders/validar-retiro"))
                        && !(rol.equals("CLIENTE") && (ruta.path().endsWith("/listo") || ruta.path().endsWith("/entregar")));
                int status = estado(ruta, bearer(entrada.getValue(), rol));
                if (permitida) {
                    assertThat(status).as(rol + " " + ruta).isNotIn(401, 403);
                } else {
                    assertThat(status).as(rol + " " + ruta).isEqualTo(403);
                }
            }
        }
    }

    @Test
    void compradorSoloVeYOperaSusPropiasComprasOrdenesQrYComprobantes() throws Exception {
        String ajeno = bearer(otroComprador, "CLIENTE");
        for (Ruta ruta : rutas()) {
            boolean deCliente = !ruta.path().equals("/compras") && !ruta.path().startsWith("/orders/ventas")
                    && !ruta.path().equals("/orders") && !ruta.path().equals("/orders/validar-retiro")
                    && !ruta.path().endsWith("/listo") && !ruta.path().endsWith("/entregar");
            if (deCliente) {
                assertThat(estado(ruta, ajeno)).as(ruta.toString()).isEqualTo(404);
            }
        }
        perform(HttpMethod.GET, "/compras", ajeno, null).andExpect(status().isOk())
                .andExpect(jsonPath("$.totalElements").value(0));
        // El propietario sí accede a lo suyo.
        perform(HttpMethod.GET, "/compras/" + compra, bearer(comprador, "CLIENTE"), null).andExpect(status().isOk());
        perform(HttpMethod.GET, "/orders/" + orden + "/boleta", bearer(comprador, "CLIENTE"), null).andExpect(status().isOk());
        perform(HttpMethod.GET, "/orders/" + orden + "/qr", bearer(comprador, "CLIENTE"), null)
                .andExpect(jsonPath("$.codigo").value(codigo));
        assertSinCambios();
    }

    @Test
    void personalDeOtraCafeteriaNoVeNiOperaPedidosAjenos() throws Exception {
        String norteCajero = bearer(cajeroNorte, "CAJERO");
        perform(HttpMethod.GET, "/orders", norteCajero, null).andExpect(status().isOk())
                .andExpect(jsonPath("$.totalElements").value(0));
        for (String path : List.of("/orders/" + orden + "/qr")) {
            perform(HttpMethod.GET, path, norteCajero, null).andExpect(status().isNotFound());
        }
        String cuerpo = "{\"codigo\":\"" + codigo + "\"}";
        perform(HttpMethod.POST, "/orders/" + orden + "/listo", norteCajero, null).andExpect(status().isNotFound());
        perform(HttpMethod.POST, "/orders/validar-retiro", norteCajero, cuerpo).andExpect(status().isNotFound());
        perform(HttpMethod.POST, "/orders/" + orden + "/entregar", norteCajero, cuerpo).andExpect(status().isNotFound());
        // El administrador de otra cafetería no ve la venta ni pide los datos de otra cafetería.
        String norteAdmin = bearer(adminNorte, "ADMIN_CAFETERIA");
        perform(HttpMethod.GET, "/orders/ventas/" + orden, norteAdmin, null).andExpect(status().isNotFound());
        perform(HttpMethod.GET, "/orders/ventas?cafeteriaId=" + central, norteAdmin, null).andExpect(status().isForbidden());
        perform(HttpMethod.GET, "/orders/ventas/resumen?cafeteriaId=" + central, norteAdmin, null)
                .andExpect(status().isForbidden());
        // El de su cafetería sí.
        perform(HttpMethod.GET, "/orders/ventas/" + orden, bearer(admin, "ADMIN_CAFETERIA"), null).andExpect(status().isOk());
        perform(HttpMethod.GET, "/orders", bearer(cajero, "CAJERO"), null).andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].ordenId").value(orden.toString()));
        assertSinCambios();
    }

    @Test
    void elClaimDeCafeteriaNoReemplazaLaAsignacionPersistida() throws Exception {
        // cajeroNorte firma un JWT que dice "central": Order consulta Auth y lo trata como norte.
        String falso = "Bearer " + sign(claims().subject(cajeroNorte.toString()).claim("role", "CAJERO")
                .claim("cafeteriaId", central.toString()).build(), KEYS, JWSAlgorithm.RS256);
        perform(HttpMethod.GET, "/orders/" + orden + "/qr", falso, null).andExpect(status().isNotFound());
        perform(HttpMethod.GET, "/orders", falso, null).andExpect(jsonPath("$.totalElements").value(0));
        String adminFalso = "Bearer " + sign(claims().subject(adminNorte.toString()).claim("role", "ADMIN_CAFETERIA")
                .claim("cafeteriaId", central.toString()).build(), KEYS, JWSAlgorithm.RS256);
        perform(HttpMethod.GET, "/orders/ventas/" + orden, adminFalso, null).andExpect(status().isNotFound());
    }

    @Test
    void asignacionAusenteRevocadaONoVerificableFallaCerrado() throws Exception {
        String cuerpo = "{\"codigo\":\"" + codigo + "\"}";
        List<Runnable> estados = List.of(
                () -> when(asignaciones.cafeteriaDe(cajero)).thenReturn(Optional.empty()),
                () -> when(asignaciones.cafeteriaDe(cajero))
                        .thenThrow(new AsignacionNoVerificableException("Auth no disponible", null)));
        for (Runnable estado : estados) {
            estado.run();
            String token = bearer(cajero, "CAJERO");
            perform(HttpMethod.GET, "/orders", token, null).andExpect(status().isForbidden());
            perform(HttpMethod.GET, "/orders/" + orden + "/qr", token, null).andExpect(status().isForbidden());
            perform(HttpMethod.POST, "/orders/validar-retiro", token, cuerpo).andExpect(status().isForbidden());
            perform(HttpMethod.POST, "/orders/" + orden + "/entregar", token, cuerpo).andExpect(status().isForbidden());
        }
        // Sin asignación desde el inicio: cajero y administrador nuevos.
        perform(HttpMethod.GET, "/orders", bearer(cajeroSinAsignacion, "CAJERO"), null).andExpect(status().isForbidden());
        perform(HttpMethod.GET, "/orders/ventas", bearer(cajeroSinAsignacion, "ADMIN_CAFETERIA"), null)
                .andExpect(status().isForbidden());
        assertSinCambios();
    }

    @Test
    void rutaInternaSoloConTokenDeServicio() throws Exception {
        String ruta = "/internal/servicios/compras/usuarios/" + comprador + "/en-curso";
        for (var actor : Map.of("CLIENTE", comprador, "CAJERO", cajero, "ADMIN_CAFETERIA", admin,
                "SUPER_ADMIN", superAdmin).entrySet()) {
            mvc.perform(get(ruta).header("Authorization", bearer(actor.getValue(), actor.getKey())))
                    .andExpect(status().isForbidden());
        }
        mvc.perform(get(ruta)).andExpect(status().isUnauthorized());
        mvc.perform(get(ruta).header("X-Internal-Service-Token", INTERNAL_TOKEN + "x")).andExpect(status().isUnauthorized());
        mvc.perform(get(ruta).header("X-Internal-Service-Token", INTERNAL_TOKEN)).andExpect(status().isOk());
    }

    /** Ningún rechazo cambió la orden ni dejó otra entrega o evento. */
    private void assertSinCambios() {
        assertThat(consultas.orden(comprador, orden).estado()).isEqualTo("listo_para_retiro");
        assertThat(jdbc.queryForObject("SELECT entregado_por FROM orden_retiros WHERE orden_id=?", UUID.class, orden)).isNull();
        assertThat(catalog.stock.values()).containsOnly(9);
    }

    private int estado(Ruta ruta, String token) throws Exception {
        return mvc.perform(builder(ruta, token)).andReturn().getResponse().getStatus();
    }

    private ResultActions perform(HttpMethod metodo, String path, String token, String cuerpo) throws Exception {
        return mvc.perform(builder(new Ruta(metodo, path, cuerpo), token));
    }

    private MockHttpServletRequestBuilder builder(Ruta ruta, String token) {
        var builder = request(ruta.metodo(), ruta.path()).header("Idempotency-Key", UUID.randomUUID());
        if (token != null) builder.header("Authorization", token);
        if (ruta.cuerpo() != null) builder.contentType(MediaType.APPLICATION_JSON).content(ruta.cuerpo());
        return builder;
    }

    private static String bearer(UUID usuario, String rol) {
        return "Bearer " + sign(claims().subject(usuario.toString()).claim("role", rol).build(), KEYS, JWSAlgorithm.RS256);
    }
}
