package cl.cloudcoffee.order_service.revision;

import static cl.cloudcoffee.order_service.persistence.JdbcInstants.utc;

import java.time.Clock;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** Recupera tras reinicios o caídas de Catalog las revisiones de órdenes no retiradas pendientes. */
@Component
@ConditionalOnProperty(name = "cloudcoffee.no-retirado.recovery-enabled", havingValue = "true", matchIfMissing = true)
public class RecuperacionRevisionNoRetirado {
    private static final Logger LOG = LoggerFactory.getLogger(RecuperacionRevisionNoRetirado.class);
    private final DiarioRevisionNoRetirado diario;
    private final RevisionNoRetiradoService revisiones;
    private final Clock clock;

    public RecuperacionRevisionNoRetirado(
            DiarioRevisionNoRetirado diario,
            RevisionNoRetiradoService revisiones,
            Clock clock) {
        this.diario = diario;
        this.revisiones = revisiones;
        this.clock = clock;
    }

    @Scheduled(fixedDelayString = "${cloudcoffee.no-retirado.scan-ms:5000}",
            initialDelayString = "${cloudcoffee.no-retirado.scan-ms:5000}")
    public void recuperar() {
        var ids = diario.jdbc().query("""
                SELECT id FROM revisiones_no_retirados
                WHERE fase='PENDIENTE' AND updated_at <= ?
                ORDER BY updated_at, id LIMIT 20
                """,
                (rs, n) -> rs.getObject(1, UUID.class),
                utc(clock.instant().minusSeconds(2)));
        for (UUID id : ids) {
            try {
                for (int paso = 0; paso < 50; paso++) {
                    var respuesta = revisiones.avanzar(id);
                    if (respuesta != null) {
                        break;
                    }
                }
            } catch (PessimisticLockingFailureException | QueryTimeoutException ocupada) {
                // Otro worker o solicitud HTTP posee la compra; el próximo barrido la retomará.
            } catch (RuntimeException error) {
                LOG.error("No se pudo recuperar la revisión de no retirado {}", id, error);
            }
        }
    }
}
