package cl.cloudcoffee.auth_service.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cl.cloudcoffee.auth_service.model.Rol;
import cl.cloudcoffee.auth_service.model.Usuario;
import cl.cloudcoffee.auth_service.repository.UsuarioRepository;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = "spring.rabbitmq.listener.simple.auto-startup=false")
@AutoConfigureMockMvc
class InternalNotificationRecipientControllerTest extends JwtTestSupport {

    private static final String ROUTE = "/internal/servicios/destinatarios-correo/{usuarioId}";

    @DynamicPropertySource
    static void privateKey(DynamicPropertyRegistry registry) {
        registry.add("JWT_PRIVATE_KEY_LOCATION", () -> PRIVATE_KEY_LOCATION);
    }

    @MockitoBean RabbitTemplate rabbitTemplate;
    @Autowired MockMvc mvc;
    @Autowired UsuarioRepository usuarios;

    @Test
    void returnsVerifiedActiveClientEmailOnlyWithInternalServiceToken() throws Exception {
        String email = UUID.randomUUID() + "@cloudcoffee.test";
        Usuario client = user(Rol.CLIENTE, email);

        request(client.getId(), INTERNAL_TOKEN)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.usuarioId").value(client.getId().toString()))
                .andExpect(jsonPath("$.email").value(email));
    }

    @Test
    void doesNotExposeUnverifiedInactiveOrNonClientEmails() throws Exception {
        Usuario unverified = new Usuario(UUID.randomUUID() + "@cloudcoffee.test", "hash", Rol.CLIENTE,
                "Ana", "Pérez", "+56912345678");
        unverified = usuarios.saveAndFlush(unverified);
        Usuario inactive = user(Rol.CLIENTE, UUID.randomUUID() + "@cloudcoffee.test");
        inactive.desactivar();
        usuarios.saveAndFlush(inactive);
        Usuario cashier = user(Rol.CAJERO, UUID.randomUUID() + "@cloudcoffee.test");

        request(unverified.getId(), INTERNAL_TOKEN).andExpect(status().isNotFound());
        request(inactive.getId(), INTERNAL_TOKEN).andExpect(status().isNotFound());
        request(cashier.getId(), INTERNAL_TOKEN).andExpect(status().isNotFound());
    }

    @Test
    void rejectsPublicRequestsAndUserJwt() throws Exception {
        Usuario client = user(Rol.CLIENTE, UUID.randomUUID() + "@cloudcoffee.test");

        mvc.perform(get(ROUTE, client.getId())).andExpect(status().isUnauthorized());
        request(client.getId(), "invalid-internal-token-000000000000")
                .andExpect(status().isUnauthorized());
        mvc.perform(get(ROUTE, client.getId()).header("Authorization", "Bearer " + JwtTestSupport.token()))
                .andExpect(status().isForbidden());
    }

    @Test
    void anonymizedClientHasNoDeliverableEmail() throws Exception {
        Usuario client = user(Rol.CLIENTE, UUID.randomUUID() + "@cloudcoffee.test");
        client.anonimizar("unused-hash");
        usuarios.saveAndFlush(client);

        request(client.getId(), INTERNAL_TOKEN).andExpect(status().isNotFound());
    }

    private org.springframework.test.web.servlet.ResultActions request(UUID userId, String token) throws Exception {
        return mvc.perform(get(ROUTE, userId).header("X-Internal-Service-Token", token));
    }

    private Usuario user(Rol role, String email) {
        Usuario usuario = new Usuario(email, "hash", role, "Ana", "Pérez", "+56912345678");
        usuario.verificar();
        return usuarios.saveAndFlush(usuario);
    }
}
