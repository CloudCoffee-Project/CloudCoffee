package cl.cloudcoffee.order_service.service;

import static cl.cloudcoffee.order_service.persistence.JdbcInstants.utc;

import cl.cloudcoffee.order_service.dto.OrdenResponse;
import cl.cloudcoffee.order_service.model.EstadoOrden;
import cl.cloudcoffee.order_service.repository.CompraRepository;
import cl.cloudcoffee.order_service.repository.OrdenRepository;
import cl.cloudcoffee.order_service.revision.EventosRevision;
import jakarta.persistence.EntityManager;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Cierra el plazo de retiro sin modificar el stock vendido.
 *
 * <p>Usa el mismo bloqueo de compra que pago, preparación y entrega. De esta forma, una entrega
 * concurrente y el vencimiento nunca pueden confirmar dos estados distintos.</p>
 */
@Service
public class VencimientoRetiroService {
    private final JdbcTemplate jdbc;
    private final CompraRepository compras;
    private final OrdenRepository ordenes;
    private final EventosRevision eventos;
    private final EntityManager entityManager;
    private final Clock clock;

    public VencimientoRetiroService(JdbcTemplate jdbc, CompraRepository compras, OrdenRepository ordenes,
            EventosRevision eventos, EntityManager entityManager, Clock clock) {
        this.jdbc = jdbc;
        this.compras = compras;
        this.ordenes = ordenes;
        this.eventos = eventos;
        this.entityManager = entityManager;
        this.clock = clock;
    }

    /** Devuelve candidatos ordenados y acotados; cada uno se revalida bajo bloqueo al vencerlo. */
    public List<UUID> buscarPendientes(int lote) {
        if (lote < 1 || lote > 1000) {
            throw new IllegalArgumentException("El lote de vencimientos debe estar entre 1 y 1000");
        }
        return jdbc.queryForList("""
                SELECT id FROM ordenes
                WHERE estado IN ('PAGADO', 'LISTO_PARA_RETIRO')
                  AND retiro_hasta IS NOT NULL AND retiro_hasta <= ?
                ORDER BY retiro_hasta, id LIMIT ?
                """, UUID.class, utc(ahora()), lote);
    }

    /**
     * Intenta vencer una orden. Repetir la operación o ejecutarla sobre una orden entregada es un no-op.
     * El evento de estado se guarda en el outbox dentro de esta misma transacción.
     */
    @Transactional
    public boolean vencer(UUID ordenId) {
        Objects.requireNonNull(ordenId, "La orden es obligatoria");
        var compraIds = jdbc.queryForList("SELECT compra_id FROM ordenes WHERE id=?", UUID.class, ordenId);
        if (compraIds.isEmpty()) return false;

        var compra = compras.findForUpdate(compraIds.getFirst()).orElse(null);
        if (compra == null) return false;
        var orden = ordenes.findConItemsByIdAndPropietario(ordenId, compra.getUsuarioId()).orElse(null);
        Instant ahora = ahora();
        if (orden == null || orden.getRetiroHasta() == null || ahora.isBefore(orden.getRetiroHasta())
                || (orden.getEstado() != EstadoOrden.PAGADO
                    && orden.getEstado() != EstadoOrden.LISTO_PARA_RETIRO)) {
            return false;
        }

        var anterior = OrdenResponse.from(orden);
        int actualizadas = jdbc.update("""
                UPDATE ordenes
                SET estado='NO_RETIRADO_PENDIENTE_REVISION', version=version+1, updated_at=?
                WHERE id=? AND estado IN ('PAGADO', 'LISTO_PARA_RETIRO') AND retiro_hasta <= ?
                """, utc(ahora), ordenId, utc(ahora));
        if (actualizadas != 1) return false;

        entityManager.clear();
        var actual = OrdenResponse.from(ordenes.findConItemsByIdAndPropietario(ordenId, compra.getUsuarioId())
                .orElseThrow());
        eventos.orden(anterior, actual, compra.getUsuarioId(), ResultadoPagoService.trace(), ahora);
        return true;
    }

    private Instant ahora() {
        return clock.instant().truncatedTo(ChronoUnit.MICROS);
    }
}
