package cl.cloudcoffee.order_service.revision;

import cl.cloudcoffee.order_service.dto.CompraResponse;
import cl.cloudcoffee.order_service.dto.OrdenResponse;
import cl.cloudcoffee.order_service.dto.PagoResponse;
import cl.cloudcoffee.order_service.dto.RevisionNoRetiradoResponse;
import cl.cloudcoffee.order_service.messaging.OrderEventJournal;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Se invoca dentro de la transacción que cambia los recursos y termina el comando. */
@Component
public class EventosRevision {
    private final OrderEventJournal events;
    public EventosRevision(OrderEventJournal events) { this.events = events; }

    public void orden(OrdenResponse anterior, OrdenResponse actual, UUID cliente, String trace, Instant ahora) {
        var payload = new LinkedHashMap<String, Object>();
        payload.put("compraId", actual.compraId()); payload.put("ordenId", actual.ordenId());
        payload.put("clienteId", cliente); payload.put("cafeteriaId", actual.cafeteriaId());
        payload.put("codigoOrden", actual.codigoOrden()); payload.put("cafeteriaNombre", actual.cafeteriaNombre());
        payload.put("estadoAnterior", anterior.estado()); payload.put("estado", actual.estado());
        payload.put("version", actual.version());
        guardar("order.orden.estado-cambiado.v1", payload, trace, ahora);
    }
    /** INT2-79: comparte versión con el cambio a entregado, con su propio eventId. Nunca incluye el código. */
    public void entregada(OrdenResponse orden, UUID cliente, String trace, Instant ahora) {
        var payload = new LinkedHashMap<String, Object>();
        payload.put("compraId", orden.compraId()); payload.put("ordenId", orden.ordenId());
        payload.put("clienteId", cliente); payload.put("cafeteriaId", orden.cafeteriaId());
        payload.put("codigoOrden", orden.codigoOrden()); payload.put("cafeteriaNombre", orden.cafeteriaNombre());
        payload.put("entregadoAt", orden.entregadoAt()); payload.put("version", orden.version());
        guardar("order.orden.entregada.v1", payload, trace, ahora);
    }
    /** INT2-127: auditoría de cierre de orden no retirada con decisiones por ítem. */
    public void noRetiradoRevisado(OrdenResponse orden, UUID cliente, UUID actorId, Instant revisadoAt,
            List<RevisionNoRetiradoResponse.DecisionItemResponse> items, String trace, Instant ahora) {
        var payload = new LinkedHashMap<String, Object>();
        payload.put("compraId", orden.compraId());
        payload.put("ordenId", orden.ordenId());
        payload.put("clienteId", cliente);
        payload.put("cafeteriaId", orden.cafeteriaId());
        payload.put("revisadoPor", actorId);
        payload.put("revisadoAt", revisadoAt);
        payload.put("items", items);
        payload.put("version", orden.version());
        guardar("order.orden.no-retirado-revisado.v1", payload, trace, ahora);
    }
    public void pago(PagoResponse pago, UUID cliente, String trace, Instant ahora) {
        var payload = new LinkedHashMap<String, Object>();
        payload.put("pagoId", pago.pagoId()); payload.put("compraId", pago.compraId());
        payload.put("clienteId", cliente); payload.put("estado", pago.estado());
        payload.put("motivo", pago.motivo()); payload.put("montoTotal", pago.montoTotal());
        payload.put("moneda", pago.moneda()); payload.put("simulado", pago.simulado());
        payload.put("version", pago.version());
        guardar("order.pago.resultado.v1", payload, trace, ahora);
    }
    public void compra(CompraResponse anterior, CompraResponse actual, String trace, Instant ahora) {
        guardar("order.compra.estado-cambiado.v1", Map.of("compraId", actual.compraId(), "clienteId", actual.clienteId(),
                "estadoAnterior", anterior.estado(), "estado", actual.estado(), "montoTotal", actual.montoTotal(),
                "moneda", actual.moneda(), "version", actual.version()), trace, ahora);
    }
    private void guardar(String tipo, Map<String, Object> payload, String trace, Instant ahora) {
        events.append(tipo, payload, trace, ahora);
    }
}
