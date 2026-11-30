package cl.cloudcoffee.catalog_service;

import static cl.cloudcoffee.catalog_service.StaffCafeteriaAuthorizationTests.CENTRAL;
import static cl.cloudcoffee.catalog_service.StaffCafeteriaAuthorizationTests.PATIO_NORTE;
import static cl.cloudcoffee.catalog_service.StaffCafeteriaAuthorizationTests.PRODUCTO_AMERICANO;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import com.nimbusds.jose.JWSAlgorithm;

import cl.cloudcoffee.security.AsignacionNoVerificableException;
import cl.cloudcoffee.security.AsignacionesCafeteria;
import cl.cloudcoffee.security.testing.JwtTestSupport;

/**
 * INT2-59: matriz de aislamiento de Catalog. Cruza rutas de superadministración, de personal y del comprador
 * con cada rol, cafetería ajena, asignación ausente/revocada, JWT inválido y token de servicio. Reutiliza el
 * seed y la configuración de {@link StaffCafeteriaAuthorizationTests} (mismo contexto de Spring).
 * Las rutas que modifican usan identificadores inexistentes: el acceso permitido termina en 404, sin cambiar
 * el seed que comparten las demás suites.
 */
@SpringBootTest(properties = {
        "management.tracing.enabled=false",
        "spring.datasource.url=jdbc:h2:mem:dev-catalog-seed;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password="
})
@AutoConfigureMockMvc
@ActiveProfiles("dev")
class AislamientoAccesoCatalogTests extends JwtTestSupport {

    static final UUID CAJERO = UUID.randomUUID();
    static final UUID ADMIN = UUID.randomUUID();
    static final UUID SUPER_ADMIN = UUID.randomUUID();
    static final UUID SIN_ASIGNACION = UUID.randomUUID();
    static final UUID INEXISTENTE = UUID.randomUUID();

    @Autowired MockMvc mvc;
    @MockitoBean AsignacionesCafeteria asignaciones;

    @BeforeEach
    void asignaciones() {
        when(asignaciones.cafeteriaDe(any())).thenReturn(Optional.empty());
        when(asignaciones.cafeteriaDe(CAJERO)).thenReturn(Optional.of(CENTRAL));
        when(asignaciones.cafeteriaDe(ADMIN)).thenReturn(Optional.of(CENTRAL));
    }

    enum Alcance { SUPER_ADMIN, ADMIN_CAFETERIA, PERSONAL, CLIENTE }

    record Ruta(HttpMethod metodo, String path, String cuerpo, Alcance alcance) {
        @Override public String toString() { return metodo + " " + path; }
    }

    static final String AJUSTE = "{\"cantidad\":1,\"motivo\":\"REPOSICION\"}";

    /** Rutas autenticadas de Catalog agrupadas por quién puede usarlas. */
    static List<Ruta> rutas(UUID cafeteria) {
        String c = "/catalog/cafeterias/" + cafeteria;
        return List.of(
                new Ruta(HttpMethod.GET, "/catalog/admin/campus", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.POST, "/catalog/admin/campus/" + INEXISTENTE + "/baja", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.GET, "/catalog/admin/cafeterias", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.GET, "/catalog/admin/cafeterias/" + cafeteria, null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.POST, "/catalog/admin/cafeterias/" + INEXISTENTE + "/baja", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.GET, "/catalog/admin/categorias", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.POST, "/catalog/admin/categorias/" + INEXISTENTE + "/baja", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.GET, "/catalog/admin/productos", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.POST, "/catalog/admin/productos/" + INEXISTENTE + "/baja", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.GET, "/catalog/admin/imagenes/productos", null, Alcance.SUPER_ADMIN),
                new Ruta(HttpMethod.GET, c, null, Alcance.ADMIN_CAFETERIA),
                new Ruta(HttpMethod.GET, c + "/productos-activos", null, Alcance.ADMIN_CAFETERIA),
                new Ruta(HttpMethod.POST, c + "/ofertas/" + INEXISTENTE + "/baja", null, Alcance.ADMIN_CAFETERIA),
                new Ruta(HttpMethod.POST, c + "/ofertas/" + INEXISTENTE + "/reactivar", null, Alcance.ADMIN_CAFETERIA),
                new Ruta(HttpMethod.GET, c + "/ofertas", null, Alcance.PERSONAL),
                new Ruta(HttpMethod.POST, c + "/ofertas/" + INEXISTENTE + "/ajustes-stock", AJUSTE, Alcance.PERSONAL),
                new Ruta(HttpMethod.GET, "/catalog/seguimientos", null, Alcance.CLIENTE),
                new Ruta(HttpMethod.POST, "/catalog/seguimientos", "{\"productoId\":\"" + INEXISTENTE + "\"}", Alcance.CLIENTE),
                new Ruta(HttpMethod.DELETE, "/catalog/seguimientos/" + INEXISTENTE, null, Alcance.CLIENTE));
    }

    @ParameterizedTest(name = "JWT {0} rechazado en todas las rutas")
    @ValueSource(strings = {"malformed", "expired", "wrong-key", "wrong-algorithm", "missing-exp", "missing-sub",
            "missing-role", "invalid-role", "future", "tampered", "hmac", "cafeteria-on-client", "cafeteria-not-uuid"})
    void jwtInvalidoOVencidoEsRechazado(String tipo) throws Exception {
        for (Ruta ruta : rutas(CENTRAL)) {
            assertThat(estado(ruta, "Bearer " + invalidToken(tipo))).as(ruta.toString()).isEqualTo(401);
        }
    }

    @Test
    void sinJwtOConTokenDeServicioNingunaRutaDeUsuarioSeAbre() throws Exception {
        for (Ruta ruta : rutas(CENTRAL)) {
            assertThat(estado(ruta, null)).as(ruta.toString()).isEqualTo(401);
            var conServicio = builder(ruta, null).header("X-Internal-Service-Token", INTERNAL_TOKEN);
            assertThat(mvc.perform(conServicio).andReturn().getResponse().getStatus()).as(ruta.toString()).isEqualTo(401);
        }
    }

    @Test
    void cadaRolSoloAlcanzaSuAlcanceYElSuperadministradorNoHeredaElDePersonal() throws Exception {
        var actores = Map.of("CLIENTE", UUID.randomUUID(), "CAJERO", CAJERO, "ADMIN_CAFETERIA", ADMIN,
                "SUPER_ADMIN", SUPER_ADMIN);
        for (var actor : actores.entrySet()) {
            String rol = actor.getKey();
            for (Ruta ruta : rutas(CENTRAL)) {
                boolean permitida = switch (ruta.alcance()) {
                    case SUPER_ADMIN -> rol.equals("SUPER_ADMIN");
                    case ADMIN_CAFETERIA -> rol.equals("ADMIN_CAFETERIA");
                    // El ajuste de stock y el inventario se permiten igual a cajero y administrador.
                    case PERSONAL -> rol.equals("CAJERO") || rol.equals("ADMIN_CAFETERIA");
                    case CLIENTE -> rol.equals("CLIENTE");
                };
                int status = estado(ruta, bearer(actor.getValue(), rol, null));
                if (permitida) {
                    assertThat(status).as(rol + " " + ruta).isNotIn(401, 403);
                } else {
                    assertThat(status).as(rol + " " + ruta).isEqualTo(403);
                }
            }
        }
    }

    @Test
    void personalNoOperaOtraCafeteriaAunqueElJwtLaDeclare() throws Exception {
        for (UUID usuario : List.of(CAJERO, ADMIN)) {
            String rol = usuario.equals(CAJERO) ? "CAJERO" : "ADMIN_CAFETERIA";
            for (String claim : new String[] {null, PATIO_NORTE.toString()}) {
                String token = bearer(usuario, rol, claim);
                for (Ruta ruta : rutas(PATIO_NORTE)) {
                    if (ruta.alcance() == Alcance.PERSONAL || ruta.alcance() == Alcance.ADMIN_CAFETERIA) {
                        assertThat(estado(ruta, token)).as(rol + " " + ruta).isEqualTo(403);
                    }
                }
            }
        }
        // Su propia cafetería sí.
        inventario(CENTRAL, bearer(CAJERO, "CAJERO", PATIO_NORTE.toString())).andExpect(status().isOk());
    }

    @Test
    void asignacionAusenteRevocadaONoVerificableFallaCerrado() throws Exception {
        inventario(CENTRAL, bearer(SIN_ASIGNACION, "CAJERO", CENTRAL.toString())).andExpect(status().isForbidden());
        inventario(CENTRAL, bearer(CAJERO, "CAJERO", null)).andExpect(status().isOk());
        // Revocada (cuenta desactivada o desasignada en Auth): rige en la solicitud siguiente.
        when(asignaciones.cafeteriaDe(CAJERO)).thenReturn(Optional.empty());
        inventario(CENTRAL, bearer(CAJERO, "CAJERO", CENTRAL.toString())).andExpect(status().isForbidden());
        when(asignaciones.cafeteriaDe(ADMIN)).thenThrow(new AsignacionNoVerificableException("Auth no disponible", null));
        for (Ruta ruta : rutas(CENTRAL)) {
            if (ruta.alcance() == Alcance.PERSONAL || ruta.alcance() == Alcance.ADMIN_CAFETERIA) {
                assertThat(estado(ruta, bearer(ADMIN, "ADMIN_CAFETERIA", CENTRAL.toString()))).as(ruta.toString())
                        .isEqualTo(403);
            }
        }
    }

    @Test
    void compradorSoloVeYRetiraSusPropiosSeguimientos() throws Exception {
        UUID duena = UUID.randomUUID();
        UUID ajena = UUID.randomUUID();
        String cuerpo = "{\"productoId\":\"" + PRODUCTO_AMERICANO + "\"}";
        String id = com.jayway.jsonpath.JsonPath.read(perform(HttpMethod.POST, "/catalog/seguimientos",
                bearer(duena, "CLIENTE", null), cuerpo).andExpect(status().isCreated()).andReturn()
                .getResponse().getContentAsString(), "$.id");

        perform(HttpMethod.GET, "/catalog/seguimientos", bearer(ajena, "CLIENTE", null), null)
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
        perform(HttpMethod.DELETE, "/catalog/seguimientos/" + id, bearer(ajena, "CLIENTE", null), null)
                .andExpect(status().isNotFound());
        perform(HttpMethod.GET, "/catalog/seguimientos", bearer(duena, "CLIENTE", null), null)
                .andExpect(jsonPath("$[0].id").value(id));
        perform(HttpMethod.DELETE, "/catalog/seguimientos/" + id, bearer(duena, "CLIENTE", null), null)
                .andExpect(status().isNoContent());
    }

    @Test
    void rutasInternasSoloConTokenDeServicio() throws Exception {
        String ruta = "/internal/servicios/catalogo/cafeterias/" + CENTRAL;
        for (var actor : Map.of("CLIENTE", UUID.randomUUID(), "CAJERO", CAJERO, "ADMIN_CAFETERIA", ADMIN,
                "SUPER_ADMIN", SUPER_ADMIN).entrySet()) {
            mvc.perform(get(ruta).header("Authorization", bearer(actor.getValue(), actor.getKey(), null)))
                    .andExpect(status().isForbidden());
        }
        mvc.perform(get(ruta)).andExpect(status().isUnauthorized());
        mvc.perform(get(ruta).header("X-Internal-Service-Token", INTERNAL_TOKEN + "x")).andExpect(status().isUnauthorized());
        // Es la ruta exacta que usa Auth (HttpCatalogoCafeterias.RUTA) al invitar o reasignar personal.
        mvc.perform(get(ruta).header("X-Internal-Service-Token", INTERNAL_TOKEN)).andExpect(status().isOk())
                .andExpect(jsonPath("$.cafeteriaId").value(CENTRAL.toString()))
                .andExpect(jsonPath("$.activa").isBoolean());
        mvc.perform(get("/internal/servicios/catalogo/cafeterias/" + INEXISTENTE)
                .header("X-Internal-Service-Token", INTERNAL_TOKEN)).andExpect(status().isNotFound());
        // La variante bajo /catalog quedaba fuera del filtro interno y la leía cualquier JWT.
        mvc.perform(get("/catalog" + ruta).header("Authorization", bearer(UUID.randomUUID(), "CLIENTE", null)))
                .andExpect(status().isNotFound());
    }

    private ResultActions inventario(UUID cafeteria, String token) throws Exception {
        return perform(HttpMethod.GET, "/catalog/cafeterias/" + cafeteria + "/ofertas", token, null);
    }

    private int estado(Ruta ruta, String token) throws Exception {
        return mvc.perform(builder(ruta, token)).andReturn().getResponse().getStatus();
    }

    private ResultActions perform(HttpMethod metodo, String path, String token, String cuerpo) throws Exception {
        return mvc.perform(builder(new Ruta(metodo, path, cuerpo, Alcance.CLIENTE), token));
    }

    private MockHttpServletRequestBuilder builder(Ruta ruta, String token) {
        var builder = request(ruta.metodo(), ruta.path()).header("Idempotency-Key", UUID.randomUUID());
        if (token != null) builder.header("Authorization", token);
        if (ruta.cuerpo() != null) builder.contentType(MediaType.APPLICATION_JSON).content(ruta.cuerpo());
        return builder;
    }

    private static String bearer(UUID usuario, String rol, String cafeteriaClaim) {
        var claims = claims().subject(usuario.toString()).claim("role", rol);
        if (cafeteriaClaim != null) claims.claim("cafeteriaId", cafeteriaClaim);
        return "Bearer " + sign(claims.build(), KEYS, JWSAlgorithm.RS256);
    }
}
