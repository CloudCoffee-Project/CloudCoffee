package cl.cloudcoffee.auth_service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.UUID;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import com.nimbusds.jose.JWSAlgorithm;

import cl.cloudcoffee.auth_service.model.AsignacionCafeteria;
import cl.cloudcoffee.auth_service.model.Rol;
import cl.cloudcoffee.auth_service.model.Usuario;
import cl.cloudcoffee.auth_service.repository.AsignacionCafeteriaRepository;
import cl.cloudcoffee.auth_service.repository.UsuarioRepository;
import cl.cloudcoffee.auth_service.service.CatalogoCafeterias;
import cl.cloudcoffee.auth_service.service.ComprasEnCurso;
import cl.cloudcoffee.auth_service.service.JwtTokenService;
import cl.cloudcoffee.auth_service.service.LoginService;
import cl.cloudcoffee.security.testing.JwtTestSupport;

/**
 * INT2-59: matriz de aislamiento de Auth. Integra escenarios cruzados (JWT inválido, rol del token frente al
 * de la base, cuenta inactiva o dada de baja, asignación ausente o revocada, autenticación entre servicios)
 * sobre las rutas existentes; el detalle de cada endpoint sigue en sus propias suites.
 */
@SpringBootTest(properties = {"spring.rabbitmq.listener.simple.auto-startup=false",
        "management.health.rabbit.enabled=false", "management.tracing.enabled=false"})
@AutoConfigureMockMvc
class AislamientoAccesoAuthTest extends JwtTestSupport {

    static final UUID CENTRAL = UUID.fromString("44444444-4444-4444-8444-444444444444");
    static final String PASSWORD = "ClaveSegura2026";

    @DynamicPropertySource
    static void privateKey(DynamicPropertyRegistry registry) {
        registry.add("JWT_PRIVATE_KEY_LOCATION", () -> PRIVATE_KEY_LOCATION);
    }

    @Autowired MockMvc mvc;
    @Autowired UsuarioRepository usuarios;
    @Autowired AsignacionCafeteriaRepository asignaciones;
    @Autowired JwtTokenService jwtTokenService;
    @Autowired LoginService loginService;
    @Autowired PasswordEncoder passwordEncoder;
    @MockitoBean RabbitTemplate rabbitTemplate;
    @MockitoBean CatalogoCafeterias catalogo;
    @MockitoBean ComprasEnCurso comprasEnCurso;

    Usuario cliente;
    Usuario cajero;
    Usuario admin;
    Usuario superAdmin;

    /**
     * Las matrices de JWT inválido y sin credenciales (78 casos) se rechazan antes de llegar a la base: no
     * crean cuentas. Así la clase hace unas 30 inserciones con bcrypt en vez de 340 y carga mucho menos H2.
     */
    @BeforeEach
    void cuentas(org.junit.jupiter.api.TestInfo prueba) {
        String metodo = prueba.getTestMethod().map(java.lang.reflect.Method::getName).orElse("");
        if (metodo.startsWith("jwtInvalido") || metodo.startsWith("sinJwt")) return;
        cliente = cuenta(Rol.CLIENTE, null);
        cajero = cuenta(Rol.CAJERO, CENTRAL);
        admin = cuenta(Rol.ADMIN_CAFETERIA, CENTRAL);
        superAdmin = cuenta(Rol.SUPER_ADMIN, null);
    }

    /** Rutas protegidas representativas: perfil propio, baja propia y administración. */
    static Stream<Arguments> rutasProtegidas() {
        return Stream.of(
                Arguments.of(HttpMethod.GET, "/auth/users/me"),
                Arguments.of(HttpMethod.PATCH, "/auth/users/me"),
                Arguments.of(HttpMethod.PATCH, "/auth/users/me/password"),
                Arguments.of(HttpMethod.POST, "/auth/users/me/baja"),
                Arguments.of(HttpMethod.GET, "/auth/admin/usuarios"),
                Arguments.of(HttpMethod.GET, "/auth/admin/usuarios/" + UUID.randomUUID()));
    }

    static Stream<Arguments> jwtInvalidoPorRuta() {
        List<String> tipos = List.of("malformed", "expired", "wrong-key", "wrong-algorithm", "missing-exp",
                "missing-sub", "missing-role", "invalid-role", "future", "tampered", "hmac", "cafeteria-on-client");
        return rutasProtegidas().flatMap(ruta -> tipos.stream()
                .map(tipo -> Arguments.of(ruta.get()[0], ruta.get()[1], tipo)));
    }

    @ParameterizedTest(name = "{0} {1} con JWT {2} -> 401")
    @MethodSource("jwtInvalidoPorRuta")
    void jwtInvalidoOVencidoEsRechazadoEnTodasLasRutasProtegidas(HttpMethod metodo, String ruta, String tipo)
            throws Exception {
        mvc.perform(request(metodo, ruta).header("Authorization", "Bearer " + invalidToken(tipo))
                .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isUnauthorized());
    }

    @ParameterizedTest(name = "{0} {1} sin credenciales o con token interno -> 401")
    @MethodSource("rutasProtegidas")
    void sinJwtOConTokenDeServicioLasRutasDeUsuarioNoSeAbren(HttpMethod metodo, String ruta) throws Exception {
        mvc.perform(request(metodo, ruta).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isUnauthorized());
        // El token entre servicios solo autentica /internal/servicios/**.
        mvc.perform(request(metodo, ruta).header("X-Internal-Service-Token", INTERNAL_TOKEN)
                .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isUnauthorized());
    }

    @Test
    void cuentaDesactivadaConAccessTokenVigenteNoUsaSuPerfilNiRenuevaSesion() throws Exception {
        String token = jwt(cliente);
        String refresh = loginService.iniciarSesion(cliente.getEmail(), PASSWORD).refreshToken();
        perfil(token).andExpect(status().isOk());

        cliente.desactivar();
        usuarios.saveAndFlush(cliente);

        perfil(token).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CUENTA_INACTIVA"));
        mvc.perform(patch("/auth/users/me").header("Authorization", token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"nombre\":\"Otro\"}")).andExpect(status().isForbidden());
        mvc.perform(patch("/auth/users/me/password").header("Authorization", token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"passwordActual\":\"" + PASSWORD + "\",\"passwordNueva\":\"OtraClave2026x\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/auth/refresh").contentType(MediaType.APPLICATION_JSON)
                .content("{\"refreshToken\":\"" + refresh + "\"}")).andExpect(status().isUnauthorized());
        Usuario recargado = recargar(cliente);
        assertThat(recargado.getNombre()).isEqualTo("Ana");
        assertThat(passwordEncoder.matches(PASSWORD, recargado.getPasswordHash())).isTrue();
    }

    @Test
    void cuentaDadaDeBajaNoRecibeDatosPersonalesConSuTokenAnterior() throws Exception {
        String token = jwt(cliente);
        cliente.anonimizar(passwordEncoder.encode(UUID.randomUUID().toString()));
        usuarios.saveAndFlush(cliente);

        mvc.perform(patch("/auth/users/me").header("Authorization", token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"nombre\":\"Ana\",\"telefono\":\"+56912345678\"}"))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("CUENTA_INACTIVA"));
        perfil(token).andExpect(status().isForbidden());
        Usuario recargado = recargar(cliente);
        assertThat(recargado.isEliminado()).isTrue();
        assertThat(recargado.getNombre()).isEqualTo("Usuario");
        assertThat(recargado.getTelefono()).isEqualTo("000000");
    }

    @Test
    void elRolDelTokenNoReemplazaElRolPersistido() throws Exception {
        // Un JWT bien firmado pero con un rol que la cuenta no tiene (p. ej. emitido antes de un cambio).
        for (Usuario cuenta : List.of(cliente, cajero, admin)) {
            String elevado = "Bearer " + sign(claims().subject(cuenta.getId().toString()).claim("role", "SUPER_ADMIN")
                    .build(), KEYS, JWSAlgorithm.RS256);
            mvc.perform(get("/auth/admin/usuarios").header("Authorization", elevado))
                    .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROL_NO_PERMITIDO"));
        }
        mvc.perform(get("/auth/admin/usuarios").header("Authorization", jwt(superAdmin))).andExpect(status().isOk());
    }

    @ParameterizedTest(name = "{0} no administra cuentas")
    @ValueSource(strings = {"CLIENTE", "CAJERO"})
    void compradorYCajeroNoAdministranCuentas(String rol) throws Exception {
        Usuario actor = "CLIENTE".equals(rol) ? cliente : cajero;
        String token = jwt(actor);
        mvc.perform(get("/auth/admin/usuarios").header("Authorization", token)).andExpect(status().isForbidden());
        mvc.perform(get("/auth/admin/usuarios/" + cajero.getId()).header("Authorization", token))
                .andExpect(status().isForbidden());
        mvc.perform(post("/auth/admin/usuarios/" + cliente.getId() + "/desactivar").header("Authorization", token))
                .andExpect(status().isForbidden());
        assertThat(recargar(cliente).isActivo()).isTrue();
    }

    @Test
    void administradorNoElevaRolesNiOperaFueraDeSuCafeteria() throws Exception {
        String token = jwt(admin);
        invitar(token, "ADMIN_CAFETERIA").andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ROL_NO_PERMITIDO"));
        // SUPER_ADMIN y CLIENTE no se invitan por esta vía para nadie: el contrato los rechaza antes.
        for (String rol : List.of("SUPER_ADMIN", "CLIENTE")) {
            invitar(token, rol).andExpect(status().isBadRequest());
            invitar(jwt(superAdmin), rol).andExpect(status().isBadRequest());
        }
        // Clientes, otros administradores y superadministradores quedan fuera de su alcance.
        for (Usuario ajeno : List.of(cliente, superAdmin)) {
            mvc.perform(get("/auth/admin/usuarios/" + ajeno.getId()).header("Authorization", token))
                    .andExpect(status().isNotFound());
            mvc.perform(post("/auth/admin/usuarios/" + ajeno.getId() + "/desactivar").header("Authorization", token))
                    .andExpect(status().isNotFound());
        }
        assertThat(recargar(superAdmin).isActivo()).isTrue();
        mvc.perform(get("/auth/admin/usuarios/" + cajero.getId()).header("Authorization", token)).andExpect(status().isOk());
    }

    @Test
    void asignacionInternaRequiereTokenDeServicioYReflejaRevocacion() throws Exception {
        asignacionInterna(cajero, INTERNAL_TOKEN).andExpect(status().isOk())
                .andExpect(jsonPath("$.cafeteriaId").value(CENTRAL.toString()));
        // Un JWT de usuario, incluso SUPER_ADMIN, no abre rutas internas; sin token o con otro token tampoco.
        mvc.perform(get("/internal/servicios/asignaciones/" + cajero.getId()).header("Authorization", jwt(superAdmin)))
                .andExpect(status().isForbidden());
        mvc.perform(get("/internal/servicios/asignaciones/" + cajero.getId())).andExpect(status().isUnauthorized());
        asignacionInterna(cajero, INTERNAL_TOKEN + "x").andExpect(status().isUnauthorized());
        // Asignación ausente: cliente, superadministrador y personal sin asignación.
        asignacionInterna(cliente, INTERNAL_TOKEN).andExpect(status().isNotFound());
        asignacionInterna(superAdmin, INTERNAL_TOKEN).andExpect(status().isNotFound());
        asignacionInterna(cuenta(Rol.CAJERO, null), INTERNAL_TOKEN).andExpect(status().isNotFound());
        // Asignación revocada al desactivar la cuenta; vuelve al reactivarla.
        cajero.desactivar();
        usuarios.saveAndFlush(cajero);
        asignacionInterna(cajero, INTERNAL_TOKEN).andExpect(status().isNotFound());
        cajero = recargar(cajero);
        cajero.reactivar();
        usuarios.saveAndFlush(cajero);
        asignacionInterna(cajero, INTERNAL_TOKEN).andExpect(status().isOk());
    }

    private Usuario cuenta(Rol rol, UUID cafeteria) {
        Usuario usuario = new Usuario("aisl-" + UUID.randomUUID() + "@uct.cl", passwordEncoder.encode(PASSWORD),
                rol, "Ana", "Pérez", "+56912345678");
        usuario.verificar();
        usuario = usuarios.saveAndFlush(usuario);
        if (cafeteria != null) asignaciones.saveAndFlush(new AsignacionCafeteria(usuario.getId(), cafeteria));
        return usuario;
    }

    private Usuario recargar(Usuario usuario) {
        return usuarios.findById(usuario.getId()).orElseThrow();
    }

    private String jwt(Usuario usuario) {
        return "Bearer " + jwtTokenService.emitir(usuario);
    }

    private ResultActions invitar(String token, String rol) throws Exception {
        return mvc.perform(post("/auth/admin/personal").header("Authorization", token)
                .header("Idempotency-Key", UUID.randomUUID()).contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + UUID.randomUUID() + "@uct.cl\",\"nombre\":\"Ana\",\"apellido\":\"Pérez\","
                        + "\"telefono\":\"+56912345678\",\"rol\":\"" + rol + "\"}"));
    }

    private ResultActions perfil(String token) throws Exception {
        return mvc.perform(get("/auth/users/me").header("Authorization", token));
    }

    private ResultActions asignacionInterna(Usuario usuario, String token) throws Exception {
        return mvc.perform(get("/internal/servicios/asignaciones/" + usuario.getId())
                .header("X-Internal-Service-Token", token));
    }
}
