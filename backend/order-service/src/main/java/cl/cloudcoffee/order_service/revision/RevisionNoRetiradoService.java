package cl.cloudcoffee.order_service.revision;

import static cl.cloudcoffee.order_service.persistence.JdbcInstants.utc;

import cl.cloudcoffee.errors.BusinessException;
import cl.cloudcoffee.order_service.creacion.CatalogoCompras;
import cl.cloudcoffee.order_service.dto.DecisionNoRetirado;
import cl.cloudcoffee.order_service.dto.OrdenResponse;
import cl.cloudcoffee.order_service.dto.RevisarNoRetiradoRequest;
import cl.cloudcoffee.order_service.dto.RevisionNoRetiradoResponse;
import cl.cloudcoffee.order_service.model.EstadoOrden;
import cl.cloudcoffee.order_service.model.Orden;
import cl.cloudcoffee.order_service.model.OrdenItem;
import cl.cloudcoffee.order_service.repository.CompraRepository;
import cl.cloudcoffee.order_service.repository.OrdenRepository;
import cl.cloudcoffee.security.AsignacionNoVerificableException;
import cl.cloudcoffee.security.AsignacionesCafeteria;
import jakarta.persistence.EntityManager;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.slf4j.MDC;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * INT2-127: cierra órdenes en {@link EstadoOrden#NO_RETIRADO_PENDIENTE_REVISION} decidiendo por
 * cada ítem y cantidad entre {@code REINGRESAR} y {@code DESCARTAR}, coordinando el reingreso
 * idempotente con Catalog sin generar reembolsos automáticos.
 */
@Service
public class RevisionNoRetiradoService {
    private final DiarioRevisionNoRetirado diario;
    private final CatalogoCompras catalogo;
    private final CompraRepository compras;
    private final OrdenRepository ordenes;
    private final AsignacionesCafeteria asignaciones;
    private final EventosRevision eventos;
    private final EntityManager em;
    private final Clock clock;
    private final TransactionTemplate tx;

    public RevisionNoRetiradoService(
            DiarioRevisionNoRetirado diario,
            CatalogoCompras catalogo,
            CompraRepository compras,
            OrdenRepository ordenes,
            AsignacionesCafeteria asignaciones,
            EventosRevision eventos,
            EntityManager em,
            Clock clock,
            PlatformTransactionManager manager) {
        this.diario = diario;
        this.catalogo = catalogo;
        this.compras = compras;
        this.ordenes = ordenes;
        this.asignaciones = asignaciones;
        this.eventos = eventos;
        this.em = em;
        this.clock = clock;
        this.tx = new TransactionTemplate(manager);
    }

    public record Respuesta(int status, String cuerpo, boolean replay, boolean reintentar) {}

    private record Inicio(UUID id, boolean replay, Respuesta respuesta) {}

    public Respuesta revisar(UUID actorId, UUID ordenId, UUID clave, RevisarNoRetiradoRequest request) {
        String ruta = "/orders/" + ordenId + "/no-retirado/revisar";
        Inicio inicio;
        try {
            inicio = tx.execute(status -> iniciar(actorId, ordenId, clave, request, ruta));
        } catch (PessimisticLockingFailureException | QueryTimeoutException ocupada) {
            return problema(409, "IDEMPOTENCY_IN_PROGRESS",
                    "La orden tiene una operación en curso.", trace(), ruta, true);
        }
        if (inicio.respuesta() != null) {
            return inicio.respuesta();
        }
        for (int paso = 0; paso < 200; paso++) {
            Respuesta respuesta;
            try {
                respuesta = avanzar(inicio.id());
            } catch (PessimisticLockingFailureException | QueryTimeoutException ocupada) {
                return problema(409, "IDEMPOTENCY_IN_PROGRESS",
                        "La orden tiene una operación en curso.", trace(), ruta, true);
            }
            if (respuesta != null) {
                return new Respuesta(respuesta.status(), respuesta.cuerpo(),
                        inicio.replay() && !respuesta.reintentar(), respuesta.reintentar());
            }
        }
        return problema(409, "IDEMPOTENCY_IN_PROGRESS",
                "La revisión continúa en curso; reintenta con la misma clave.", trace(), ruta, true);
    }

    private Inicio iniciar(UUID actorId, UUID ordenId, UUID clave, RevisarNoRetiradoRequest request, String ruta) {
        UUID cafeteriaId = cafeteriaAsignada(actorId);
        var compraIds = diario.jdbc().queryForList(
                "SELECT compra_id FROM ordenes WHERE id=? AND cafeteria_id=?",
                UUID.class, ordenId, cafeteriaId);
        if (compraIds.isEmpty()) {
            throw error(HttpStatus.NOT_FOUND, "ORDEN_NO_ENCONTRADA",
                    "No existe una orden accesible con ese identificador.");
        }
        UUID compraId = compraIds.getFirst();
        diario.bloquearCompraNowait(compraId);

        var compra = compras.findForUpdate(compraId)
                .orElseThrow(() -> error(HttpStatus.NOT_FOUND, "ORDEN_NO_ENCONTRADA",
                        "No existe una orden accesible con ese identificador."));
        var orden = ordenes.findConItemsByIdAndPropietario(ordenId, compra.getUsuarioId())
                .orElseThrow(() -> error(HttpStatus.NOT_FOUND, "ORDEN_NO_ENCONTRADA",
                        "No existe una orden accesible con ese identificador."));

        PlanNoRetirado plan = construirPlan(orden, request);
        String hashCuerpo = hashCanonica(plan.lineas);

        var previos = diario.previos(actorId, ordenId, clave);
        if (!previos.isEmpty()) {
            var existente = diario.buscar(previos.getFirst());
            if (!existente.hashCuerpo().equals(hashCuerpo)) {
                throw error(HttpStatus.CONFLICT, "IDEMPOTENCY_CONFLICT",
                        "La clave de idempotencia ya se usó con una decisión diferente.");
            }
            if ("TERMINADA".equals(existente.fase())) {
                return new Inicio(existente.id(), true,
                        new Respuesta(existente.status(), existente.respuesta(), true, false));
            }
            return new Inicio(existente.id(), true, null);
        }

        if (diario.existePendienteEnOrden(ordenId)) {
            return new Inicio(null, false, problema(409, "IDEMPOTENCY_IN_PROGRESS",
                    "La orden tiene una revisión en curso.", trace(), ruta, true));
        }

        if (orden.getEstado() != EstadoOrden.NO_RETIRADO_PENDIENTE_REVISION) {
            throw error(HttpStatus.CONFLICT, "ESTADO_INVALIDO",
                    "Solo se pueden revisar órdenes en estado no_retirado_pendiente_revision.");
        }

        UUID revisionId = UUID.randomUUID();
        for (PlanNoRetirado.Linea linea : plan.lineas) {
            if (DecisionNoRetirado.REINGRESAR.name().equals(linea.decision)) {
                linea.reingresoKey = UUID.nameUUIDFromBytes(
                        ("no-retirado:" + revisionId + ":" + linea.ordenItemId).getBytes(StandardCharsets.UTF_8));
            }
        }
        diario.insertar(revisionId, ordenId, compraId, actorId, cafeteriaId, clave, hashCuerpo, plan, trace(), ahora());
        return new Inicio(revisionId, false, null);
    }

    public Respuesta avanzar(UUID revisionId) {
        return tx.execute(status -> {
            var r = diario.buscar(revisionId);
            if ("TERMINADA".equals(r.fase())) {
                return new Respuesta(r.status(), r.respuesta(), true, false);
            }
            diario.bloquearCompraNowait(r.compraId());
            var compra = compras.findForUpdate(r.compraId()).orElseThrow();
            r = diario.buscar(revisionId);
            if ("TERMINADA".equals(r.fase())) {
                return new Respuesta(r.status(), r.respuesta(), true, false);
            }

            PlanNoRetirado plan = diario.json().readValue(r.plan(), PlanNoRetirado.class);
            String ruta = "/orders/" + r.ordenId() + "/no-retirado/revisar";
            try {
                for (PlanNoRetirado.Linea linea : plan.lineas) {
                    if (DecisionNoRetirado.REINGRESAR.name().equals(linea.decision) && !linea.reingresado) {
                        catalogo.reingresar(
                                r.ordenId(),
                                linea.ofertaId,
                                r.actorId(),
                                linea.reingresoKey,
                                linea.cantidad,
                                "Reingreso orden no retirada " + plan.codigoOrden);
                        linea.reingresado = true;
                        diario.guardarPlan(r.id(), plan, ahora());
                        return null;
                    }
                }
                return completar(r, compra.getUsuarioId(), plan);
            } catch (CatalogoCompras.NoDisponible unavailable) {
                diario.tocarActualizacion(r.id(), ahora());
                return problema(503, "OPERACION_PENDIENTE",
                        "No se pudo completar el reingreso en catálogo; reintenta con la misma clave.",
                        r.traceId(), ruta, true);
            } catch (CatalogoCompras.Rechazo rechazo) {
                Respuesta errorResp = problema(409, rechazo.code,
                        "Catálogo rechazó el reingreso de stock.", r.traceId(), ruta, false);
                diario.terminar(r.id(), 409, errorResp.cuerpo(), ahora());
                return errorResp;
            }
        });
    }

    private Respuesta completar(DiarioRevisionNoRetirado.Registro r, UUID clienteId, PlanNoRetirado plan) {
        Instant ahora = ahora();
        var ordenAnterior = OrdenResponse.from(
                ordenes.findConItemsByIdAndPropietario(r.ordenId(), clienteId).orElseThrow());

        diario.registrarAuditoria(r.id(), r.ordenId(), r.actorId(), ahora, plan.lineas);

        int actualizadas = diario.jdbc().update("""
                UPDATE ordenes
                SET estado='NO_RETIRADO_FINAL', version=version+1, updated_at=?
                WHERE id=? AND estado='NO_RETIRADO_PENDIENTE_REVISION'
                """, utc(ahora), r.ordenId());
        if (actualizadas != 1) {
            throw new IllegalStateException("La orden cambió durante la revisión de no retirado.");
        }

        em.clear();
        var ordenActual = OrdenResponse.from(
                ordenes.findConItemsByIdAndPropietario(r.ordenId(), clienteId).orElseThrow());
        var decisiones = diario.listarDecisiones(r.ordenId());

        eventos.orden(ordenAnterior, ordenActual, clienteId, r.traceId(), ahora);
        eventos.noRetiradoRevisado(ordenActual, clienteId, r.actorId(), ahora, decisiones, r.traceId(), ahora);

        var body = new RevisionNoRetiradoResponse(ordenActual, r.actorId(), ahora, decisiones);
        String cuerpo = diario.json().writeValueAsString(body);
        diario.terminar(r.id(), 200, cuerpo, ahora);
        return new Respuesta(200, cuerpo, false, false);
    }

    private PlanNoRetirado construirPlan(Orden orden, RevisarNoRetiradoRequest request) {
        if (request == null || request.items() == null || request.items().isEmpty()) {
            throw error(HttpStatus.BAD_REQUEST, "SOLICITUD_INVALIDA",
                    "Debe especificar las decisiones por ítem.");
        }
        Map<UUID, OrdenItem> porItemId = new HashMap<>();
        Map<UUID, OrdenItem> porOfertaId = new HashMap<>();
        for (OrdenItem item : orden.getItems()) {
            porItemId.put(item.getId(), item);
            porOfertaId.put(item.getOfertaId(), item);
        }

        Map<UUID, Integer> sumaPorItem = new HashMap<>();
        Set<String> clavesUnicas = new HashSet<>();
        List<PlanNoRetirado.Linea> lineas = new ArrayList<>();

        for (var entrada : request.items()) {
            if (entrada == null || entrada.decision() == null || entrada.cantidad() == null) {
                throw error(HttpStatus.BAD_REQUEST, "SOLICITUD_INVALIDA",
                        "Cada decisión debe incluir ítem, decision y cantidad.");
            }
            if (entrada.cantidad() < 1 || entrada.cantidad() > 100) {
                throw error(HttpStatus.BAD_REQUEST, "CANTIDAD_INVALIDA",
                        "La cantidad por decisión debe estar entre 1 y 100.");
            }
            OrdenItem item = resolverItem(entrada, porItemId, porOfertaId);
            String claveUnica = item.getId() + ":" + entrada.decision().name();
            if (!clavesUnicas.add(claveUnica)) {
                throw error(HttpStatus.BAD_REQUEST, "DECISION_DUPLICADA",
                        "No se puede repetir la misma decisión para el mismo ítem.");
            }
            sumaPorItem.merge(item.getId(), entrada.cantidad(), Integer::sum);

            var linea = new PlanNoRetirado.Linea();
            linea.ordenItemId = item.getId();
            linea.ofertaId = item.getOfertaId();
            linea.productoId = item.getProductoId();
            linea.decision = entrada.decision().name();
            linea.cantidad = entrada.cantidad();
            linea.reingresado = false;
            lineas.add(linea);
        }

        for (OrdenItem item : orden.getItems()) {
            int decidido = sumaPorItem.getOrDefault(item.getId(), 0);
            if (decidido != item.getCantidad()) {
                throw error(HttpStatus.BAD_REQUEST, "CANTIDADES_INVALIDAS",
                        "La suma de decisiones para el ítem " + item.getId()
                                + " (" + decidido + ") debe coincidir exactamente con la cantidad original ("
                                + item.getCantidad() + ").");
            }
        }

        lineas.sort(Comparator
                .comparing((PlanNoRetirado.Linea l) -> l.ordenItemId.toString())
                .thenComparing(l -> l.decision));

        var plan = new PlanNoRetirado();
        plan.codigoOrden = orden.getCodigoOrden();
        plan.lineas = lineas;
        return plan;
    }

    private static OrdenItem resolverItem(
            RevisarNoRetiradoRequest.ItemDecisionRequest entrada,
            Map<UUID, OrdenItem> porItemId,
            Map<UUID, OrdenItem> porOfertaId) {
        OrdenItem porId = entrada.ordenItemId() == null ? null : porItemId.get(entrada.ordenItemId());
        OrdenItem porOferta = entrada.ofertaId() == null ? null : porOfertaId.get(entrada.ofertaId());
        if (entrada.ordenItemId() != null && entrada.ofertaId() != null) {
            if (porId == null || porOferta == null || !porId.getId().equals(porOferta.getId())) {
                throw error(HttpStatus.BAD_REQUEST, "ITEM_NO_PERTENECE_A_ORDEN",
                        "ordenItemId y ofertaId no coinciden con un ítem de la orden.");
            }
            return porId;
        }
        OrdenItem encontrado = porId != null ? porId : porOferta;
        if (encontrado == null) {
            throw error(HttpStatus.BAD_REQUEST, "ITEM_NO_PERTENECE_A_ORDEN",
                    "El ítem indicado no pertenece a la orden.");
        }
        return encontrado;
    }

    private String hashCanonica(List<PlanNoRetirado.Linea> lineas) {
        List<Map<String, Object>> canonica = lineas.stream()
                .map(l -> Map.<String, Object>of(
                        "ordenItemId", l.ordenItemId.toString(),
                        "decision", l.decision,
                        "cantidad", l.cantidad))
                .toList();
        String texto = diario.json().writeValueAsString(canonica);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(texto.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 no disponible", e);
        }
    }

    private UUID cafeteriaAsignada(UUID actorId) {
        try {
            return asignaciones.cafeteriaDe(actorId)
                    .orElseThrow(() -> error(HttpStatus.FORBIDDEN, "ASIGNACION_NO_AUTORIZADA",
                            "Se requiere una cafetería asignada y verificable en Auth."));
        } catch (AsignacionNoVerificableException exception) {
            throw error(HttpStatus.FORBIDDEN, "ASIGNACION_NO_AUTORIZADA",
                    "Se requiere una cafetería asignada y verificable en Auth.");
        }
    }

    private Respuesta problema(int status, String code, String detail, String trace, String ruta, boolean reintentar) {
        var body = new LinkedHashMap<String, Object>();
        body.put("type", "/problems/" + code.toLowerCase(Locale.ROOT).replace('_', '-'));
        body.put("title", "No se pudo completar la revisión de no retirado");
        body.put("status", status);
        body.put("detail", detail);
        body.put("code", code);
        body.put("traceId", trace);
        body.put("timestamp", ahora());
        body.put("instance", ruta);
        return new Respuesta(status, diario.json().writeValueAsString(body), false, reintentar);
    }

    private static BusinessException error(HttpStatus status, String code, String detail) {
        return new BusinessException(status,
                URI.create("/problems/" + code.toLowerCase(Locale.ROOT).replace('_', '-')),
                "No se pudo completar la revisión de no retirado", detail, code);
    }

    private Instant ahora() {
        return clock.instant().truncatedTo(ChronoUnit.MICROS);
    }

    private static String trace() {
        String mdc = MDC.get("traceId");
        return mdc != null && mdc.matches("[a-fA-F0-9]{32}") ? mdc : UUID.randomUUID().toString().replace("-", "");
    }
}
