package cl.cloudcoffee.order_service.revision;

import static cl.cloudcoffee.order_service.persistence.JdbcInstants.read;
import static cl.cloudcoffee.order_service.persistence.JdbcInstants.utc;

import cl.cloudcoffee.errors.BusinessException;
import cl.cloudcoffee.order_service.dto.DecisionNoRetirado;
import cl.cloudcoffee.order_service.dto.RevisionNoRetiradoResponse;
import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.UncategorizedSQLException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.json.JsonMapper;

@Repository
public class DiarioRevisionNoRetirado {
    private final JdbcTemplate jdbc;
    private final JsonMapper json;

    public DiarioRevisionNoRetirado(JdbcTemplate jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public JdbcTemplate jdbc() {
        return jdbc;
    }

    public JsonMapper json() {
        return json;
    }

    public record Registro(
            UUID id,
            UUID ordenId,
            UUID compraId,
            UUID actorId,
            UUID cafeteriaId,
            UUID clave,
            String hashCuerpo,
            String plan,
            String fase,
            Integer status,
            String respuesta,
            String traceId) {
    }

    public List<UUID> previos(UUID actorId, UUID ordenId, UUID clave) {
        return jdbc.queryForList(
                "SELECT id FROM revisiones_no_retirados WHERE actor_id=? AND orden_id=? AND clave=?",
                UUID.class, actorId, ordenId, clave);
    }

    public boolean existePendienteEnOrden(UUID ordenId) {
        var ids = jdbc.queryForList(
                "SELECT id FROM revisiones_no_retirados WHERE orden_id=? AND fase='PENDIENTE'",
                UUID.class, ordenId);
        return !ids.isEmpty();
    }

    public void bloquearCompraNowait(UUID compraId) {
        try {
            jdbc.queryForList("SELECT id FROM compras WHERE id=? FOR UPDATE NOWAIT", UUID.class, compraId);
        } catch (UncategorizedSQLException error) {
            if ("55P03".equals(error.getSQLException().getSQLState())) {
                throw new CannotAcquireLockException("Compra ocupada", error);
            }
            throw error;
        }
    }

    public Registro buscar(UUID id) {
        try {
            return jdbc.queryForObject("SELECT * FROM revisiones_no_retirados WHERE id=?",
                    (rs, n) -> new Registro(
                            rs.getObject("id", UUID.class),
                            rs.getObject("orden_id", UUID.class),
                            rs.getObject("compra_id", UUID.class),
                            rs.getObject("actor_id", UUID.class),
                            rs.getObject("cafeteria_id", UUID.class),
                            rs.getObject("clave", UUID.class),
                            rs.getString("hash_cuerpo"),
                            rs.getString("plan"),
                            rs.getString("fase"),
                            (Integer) rs.getObject("status"),
                            rs.getString("respuesta"),
                            rs.getString("trace_id")),
                    id);
        } catch (EmptyResultDataAccessException expirada) {
            throw new BusinessException(HttpStatus.CONFLICT, URI.create("/problems/idempotency-expired"),
                    "Intención expirada",
                    "La intención superó su retención. Consulta el estado actual de la orden.",
                    "IDEMPOTENCY_EXPIRED");
        }
    }

    public void insertar(UUID id, UUID ordenId, UUID compraId, UUID actorId, UUID cafeteriaId,
            UUID clave, String hashCuerpo, PlanNoRetirado plan, String traceId, Instant ahora) {
        jdbc.update("""
                INSERT INTO revisiones_no_retirados (
                    id, orden_id, compra_id, actor_id, cafeteria_id, clave, hash_cuerpo, plan,
                    trace_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                id, ordenId, compraId, actorId, cafeteriaId, clave, hashCuerpo,
                json.writeValueAsString(plan), traceId, utc(ahora), utc(ahora));
    }

    public void guardarPlan(UUID id, PlanNoRetirado plan, Instant ahora) {
        jdbc.update("UPDATE revisiones_no_retirados SET plan=?, updated_at=? WHERE id=?",
                json.writeValueAsString(plan), utc(ahora), id);
    }

    public void tocarActualizacion(UUID id, Instant ahora) {
        jdbc.update("UPDATE revisiones_no_retirados SET updated_at=? WHERE id=?", utc(ahora), id);
    }

    public void terminar(UUID id, int status, String cuerpo, Instant ahora) {
        jdbc.update("""
                UPDATE revisiones_no_retirados
                SET fase='TERMINADA', status=?, respuesta=?, updated_at=?, completed_at=?
                WHERE id=?
                """, status, cuerpo, utc(ahora), utc(ahora), id);
    }

    public void registrarAuditoria(UUID revisionId, UUID ordenId, UUID actorId, Instant revisadoAt,
            List<PlanNoRetirado.Linea> lineas) {
        jdbc.update("""
                INSERT INTO orden_no_retirado_revisiones (id, orden_id, revisado_por, revisado_at, created_at)
                VALUES (?, ?, ?, ?, ?)
                """, revisionId, ordenId, actorId, utc(revisadoAt), utc(revisadoAt));
        for (PlanNoRetirado.Linea linea : lineas) {
            jdbc.update("""
                    INSERT INTO orden_no_retirado_decisiones (
                        id, revision_id, orden_id, orden_item_id, oferta_id, producto_id, decision, cantidad, reingresado)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    UUID.randomUUID(), revisionId, ordenId, linea.ordenItemId, linea.ofertaId, linea.productoId,
                    linea.decision, linea.cantidad, linea.reingresado);
        }
    }

    public List<RevisionNoRetiradoResponse.DecisionItemResponse> listarDecisiones(UUID ordenId) {
        return jdbc.query("""
                SELECT orden_item_id, oferta_id, producto_id, decision, cantidad, reingresado
                FROM orden_no_retirado_decisiones
                WHERE orden_id=?
                ORDER BY orden_item_id, decision
                """,
                (rs, n) -> new RevisionNoRetiradoResponse.DecisionItemResponse(
                        rs.getObject("orden_item_id", UUID.class),
                        rs.getObject("oferta_id", UUID.class),
                        rs.getObject("producto_id", UUID.class),
                        DecisionNoRetirado.valueOf(rs.getString("decision")),
                        rs.getInt("cantidad"),
                        rs.getBoolean("reingresado")),
                ordenId);
    }

    public Instant buscarFechaRevision(UUID ordenId) {
        return jdbc.queryForObject("SELECT revisado_at FROM orden_no_retirado_revisiones WHERE orden_id=?",
                (rs, n) -> read(rs, "revisado_at"), ordenId);
    }
}
