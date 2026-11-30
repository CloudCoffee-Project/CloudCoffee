package cl.cloudcoffee.notification_service;

import static org.assertj.core.api.Assertions.assertThat;

import cl.cloudcoffee.security.testing.JwtTestSupport;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.test.context.ActiveProfiles;

/** INT2-57: verifica carga idempotente de dispositivos ficticios solo bajo perfil dev. */
@SpringBootTest(properties = {
        "management.tracing.enabled=false",
        "spring.rabbitmq.listener.simple.auto-startup=false",
        "management.health.rabbit.enabled=false",
        "management.health.mail.enabled=false",
        "spring.datasource.url=jdbc:h2:mem:dev-notification-seed;MODE=PostgreSQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password="
})
@ActiveProfiles("dev")
class DevNotificacionesSeedIntegrationTests extends JwtTestSupport {

    static final String SEED = "db/seed/dev/R__seed_notificaciones_desarrollo.sql";

    @Autowired DataSource dataSource;
    @Autowired JdbcTemplate jdbc;

    @Test
    void seedCargaDispositivosDeDosUsuariosYEsIdempotente() {
        Integer inicial = jdbc.queryForObject("SELECT COUNT(*) FROM notification_device_token", Integer.class);
        assertThat(inicial).isEqualTo(2);

        new ResourceDatabasePopulator(new ClassPathResource(SEED)).execute(dataSource);

        Integer trasRecarga = jdbc.queryForObject("SELECT COUNT(*) FROM notification_device_token", Integer.class);
        assertThat(trasRecarga).isEqualTo(2);
    }
}
