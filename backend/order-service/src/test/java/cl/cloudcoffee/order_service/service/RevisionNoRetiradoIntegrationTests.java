package cl.cloudcoffee.order_service.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cl.cloudcoffee.order_service.dto.CompraResponse;
import cl.cloudcoffee.order_service.dto.OrdenResponse;
import cl.cloudcoffee.order_service.model.EstadoPago;
import cl.cloudcoffee.order_service.repository.PagoRepository;
import cl.cloudcoffee.order_service.revision.RecuperacionRevisionNoRetirado;
import cl.cloudcoffee.security.AsignacionNoVerificableException;
import cl.cloudcoffee.security.AsignacionesCafeteria;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.nimbusds.jose.JWSAlgorithm;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * INT2-127: pruebas de integración para revisión de órdenes no retiradas por ítem/cantidad,
 * permisos por rol y cafetería, idempotencia, concurrencia y recuperación durable.
 */
@SpringBootTest(properties = {
        "management.tracing.enabled=false",
        "cloudcoffee.creation.recovery-enabled=false",
        "cloudcoffee.revision.recovery-enabled=false",
        "cloudcoffee.no-retirado.recovery-enabled=true",
        "cloudcoffee.no-retirado.scan-ms=3600000",
        "cloudcoffee.retiro.encryption-key=" + CredencialesRetiroTest.KEY
})
@AutoConfigureMockMvc
@Import(ResultadoPagoIntegrationTests.Config.class)
class RevisionNoRetiradoIntegrationTests extends JwtTestSupport {

    static final Instant AHORA = Instant.parse("2026-11-23T16:00:00Z");

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired JsonMapper json;
    @Autowired ConsultaComprasService consultas;
    @Autowired VencimientoRetiroService vencimientos;
    @Autowired RecuperacionRevisionNoRetirado recuperacion;
    @Autowired PagoRepository pagos;
    @Autowired ResultadoPagoIntegrationTests.CatalogFake catalog;
    @MockitoBean AsignacionesCafeteria asignaciones;
    @MockitoBean Clock clock;

    final UUID comprador = UUID.randomUUID();
    final UUID cajero = UUID.randomUUID();
    final UUID adminCafeteria = UUID.randomUUID();
    final UUID cajeroOtraCafeteria = UUID.randomUUID();
    final UUID personalSinAsignacion = UUID.randomUUID();
    final UUID superAdmin = UUID.randomUUID();
    final UUID central = UUID.randomUUID();
    final UUID norte = UUID.randomUUID();
    final AtomicReference<Instant> relojActual = new AtomicReference<>(AHORA);

    UUID oferta1;
    UUID oferta2;

    @BeforeEach
    void preparar() {
        relojActual.set(AHORA);
        when(clock.instant()).thenAnswer(inv -> relojActual.get());
        when(clock.getZone()).thenReturn(ZoneOffset.UTC);
        when(asignaciones.cafeteriaDe(any())).thenReturn(Optional.empty());
        when(asignaciones.cafeteriaDe(cajero)).thenReturn(Optional.of(central));
        when(asignaciones.cafeteriaDe(adminCafeteria)).thenReturn(Optional.of(central));
        when(asignaciones.cafeteriaDe(cajeroOtraCafeteria)).thenReturn(Optional.of(norte));
        catalog.reset();
        jdbc.update("DELETE FROM orden_no_retirado_decisiones");
        jdbc.update("DELETE FROM orden_no_retirado_revisiones");
        jdbc.update("DELETE FROM revisiones_no_retirados");
        jdbc.update("DELETE FROM order_outbox");
        UUID campus = UUID.randomUUID();
        oferta1 = catalog.oferta(campus, central, 1800, 10);
        oferta2 = catalog.oferta(campus, central, 1200, 10);
    }

    @Test
    void decisionMixtaReingresaYDescartaSinReembolsoYPublicaOutbox() throws Exception {
        OrdenResponse orden = crearOrdenVencida(3, 2);
        UUID item1Id = itemPorOferta(orden, oferta1);
        UUID item2Id = itemPorOferta(orden, oferta2);
        jdbc.update("DELETE FROM order_outbox");

        String cuerpo = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", 2),
                Map.of("ordenItemId", item1Id, "decision", "DESCARTAR", "cantidad", 1),
                Map.of("ordenItemId", item2Id, "decision", "DESCARTAR", "cantidad", 2))));

        relojActual.set(AHORA.plusSeconds(7300));
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.orden.estado").value("no_retirado_final"))
                .andExpect(jsonPath("$.revisadoPor").value(cajero.toString()))
                .andExpect(jsonPath("$.items.length()").value(3));

        // Stock inicial 10 - 3 vendidos = 7; reingresan 2 -> 9. Oferta2: 10 - 2 = 8; descartar no aumenta -> 8.
        assertThat(catalog.stock.get(oferta1)).isEqualTo(9);
        assertThat(catalog.stock.get(oferta2)).isEqualTo(8);

        // Auditoría persistida
        Integer revCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM orden_no_retirado_revisiones WHERE orden_id=? AND revisado_por=?",
                Integer.class, orden.ordenId(), cajero);
        assertThat(revCount).isEqualTo(1);
        Integer decCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM orden_no_retirado_decisiones WHERE orden_id=?",
                Integer.class, orden.ordenId());
        assertThat(decCount).isEqualTo(3);

        // No genera reembolso automático: pago permanece APROBADO.
        var pago = pagos.findByCompraId(orden.compraId()).orElseThrow();
        assertThat(pago.getEstado()).isEqualTo(EstadoPago.APROBADO);

        // Outbox publicado sin duplicados: 1 estado-cambiado + 1 no-retirado-revisado.
        List<String> tipos = jdbc.queryForList(
                "SELECT event_type FROM order_outbox", String.class);
        assertThat(tipos).containsExactlyInAnyOrder(
                "order.orden.estado-cambiado.v1",
                "order.orden.no-retirado-revisado.v1");
    }

    @Test
    void adminCafeteriaAutorizadoPuedeRevisar() throws Exception {
        OrdenResponse orden = crearOrdenVencida(2, 1);
        UUID item1Id = itemPorOferta(orden, oferta1);
        UUID item2Id = itemPorOferta(orden, oferta2);

        String cuerpo = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "REINGRESAR", "cantidad", 1))));

        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(adminCafeteria, "ADMIN_CAFETERIA"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.orden.estado").value("no_retirado_final"))
                .andExpect(jsonPath("$.revisadoPor").value(adminCafeteria.toString()));

        assertThat(catalog.stock.get(oferta1)).isEqualTo(10);
        assertThat(catalog.stock.get(oferta2)).isEqualTo(10);
    }

    @Test
    void rechazaCantidadesIncompletasNegativasOSuperioresALasOriginales() throws Exception {
        OrdenResponse orden = crearOrdenVencida(3, 2);
        UUID item1Id = itemPorOferta(orden, oferta1);
        UUID item2Id = itemPorOferta(orden, oferta2);

        // Incompletas (falta item2 o suma < 3 en item1)
        String incompleta = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "DESCARTAR", "cantidad", 2))));
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(incompleta))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CANTIDADES_INVALIDAS"));

        // Negativa
        String negativa = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", -1),
                Map.of("ordenItemId", item2Id, "decision", "DESCARTAR", "cantidad", 2))));
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(negativa))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CANTIDAD_INVALIDA"));

        // Superior a la original (2 + 2 = 4 > 3)
        String superior = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", 2),
                Map.of("ordenItemId", item1Id, "decision", "DESCARTAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "DESCARTAR", "cantidad", 2))));
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(superior))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CANTIDADES_INVALIDAS"));

        // Stock y estado intactos
        assertThat(catalog.stock.get(oferta1)).isEqualTo(7);
        assertThat(catalog.stock.get(oferta2)).isEqualTo(8);
        assertThat(consultas.compra(comprador, orden.compraId()).ordenes().getFirst().estado())
                .isEqualTo("no_retirado_pendiente_revision");
    }

    @Test
    void rechazaEstadoIncorrectoCafeteriaAjenaYRolNoAutorizado() throws Exception {
        OrdenResponse ordenPagada = crearOrdenPagada(2, 1);
        UUID item1Id = itemPorOferta(ordenPagada, oferta1);
        UUID item2Id = itemPorOferta(ordenPagada, oferta2);
        String cuerpo = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "DESCARTAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "DESCARTAR", "cantidad", 1))));

        // Orden en estado PAGADO (no vencida) -> 409 ESTADO_INVALIDO
        mvc.perform(post("/orders/" + ordenPagada.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ESTADO_INVALIDO"));

        // Vencer la orden
        relojActual.set(AHORA.plusSeconds(7201));
        assertThat(vencimientos.vencer(ordenPagada.ordenId())).isTrue();

        // Rol CLIENTE -> 403
        mvc.perform(post("/orders/" + ordenPagada.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(comprador, "CLIENTE"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ROL_NO_PERMITIDO"));

        // Rol SUPER_ADMIN -> 403
        mvc.perform(post("/orders/" + ordenPagada.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(superAdmin, "SUPER_ADMIN"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ROL_NO_PERMITIDO"));

        // Sin asignación -> 403
        mvc.perform(post("/orders/" + ordenPagada.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(personalSinAsignacion, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ASIGNACION_NO_AUTORIZADA"));

        // Auth no verificable -> 403
        when(asignaciones.cafeteriaDe(cajeroOtraCafeteria))
                .thenThrow(new AsignacionNoVerificableException("auth caído", new RuntimeException()));
        mvc.perform(post("/orders/" + ordenPagada.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajeroOtraCafeteria, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ASIGNACION_NO_AUTORIZADA"));

        // Otra cafetería -> 404
        org.mockito.Mockito.doReturn(Optional.of(norte)).when(asignaciones).cafeteriaDe(cajeroOtraCafeteria);
        mvc.perform(post("/orders/" + ordenPagada.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajeroOtraCafeteria, "CAJERO"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ORDEN_NO_ENCONTRADA"));
    }

    @Test
    void idempotenciaRepiteSinDuplicarStockYRechazaConflictoDeContenido() throws Exception {
        OrdenResponse orden = crearOrdenVencida(2, 1);
        UUID item1Id = itemPorOferta(orden, oferta1);
        UUID item2Id = itemPorOferta(orden, oferta2);
        UUID key = UUID.randomUUID();
        jdbc.update("DELETE FROM order_outbox");

        String cuerpo = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "DESCARTAR", "cantidad", 1))));

        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isOk())
                .andExpect(header().doesNotExist("Idempotency-Replayed"));

        // Repetición con la misma clave y mismo contenido
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isOk())
                .andExpect(header().string("Idempotency-Replayed", "true"))
                .andExpect(jsonPath("$.orden.estado").value("no_retirado_final"));

        // Misma clave con contenido diferente -> 409 IDEMPOTENCY_CONFLICT
        String cuerpoDistinto = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "DESCARTAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "DESCARTAR", "cantidad", 1))));
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpoDistinto))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));

        assertThat(catalog.stock.get(oferta1)).isEqualTo(10);
        assertThat(catalog.ofertasReingresadas).containsExactly(oferta1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM order_outbox", Integer.class)).isEqualTo(2);
    }

    @Test
    void solicitudesConcurrentesIncrementanStockUnaSolaVezYNoDuplicanOutbox() throws Exception {
        OrdenResponse orden = crearOrdenVencida(2, 1);
        UUID item1Id = itemPorOferta(orden, oferta1);
        UUID item2Id = itemPorOferta(orden, oferta2);
        jdbc.update("DELETE FROM order_outbox");

        String cuerpo = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "REINGRESAR", "cantidad", 1))));

        int hilos = 4;
        var latch = new CountDownLatch(1);
        var pool = Executors.newFixedThreadPool(hilos);
        try {
            List<Callable<Integer>> tareas = new ArrayList<>();
            for (int i = 0; i < hilos; i++) {
                UUID clavePropia = UUID.randomUUID();
                tareas.add(() -> {
                    latch.await(5, TimeUnit.SECONDS);
                    return mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                                    .header("Authorization", bearer(cajero, "CAJERO"))
                                    .header("Idempotency-Key", clavePropia)
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(cuerpo))
                            .andReturn().getResponse().getStatus();
                });
            }
            latch.countDown();
            List<Integer> estados = new ArrayList<>();
            for (var futuro : pool.invokeAll(tareas)) {
                estados.add(futuro.get(10, TimeUnit.SECONDS));
            }
            assertThat(estados).filteredOn(s -> s == 200).hasSize(1);
            assertThat(estados).filteredOn(s -> s != 200).allMatch(s -> s == 409);
        } finally {
            pool.shutdownNow();
        }

        assertThat(catalog.stock.get(oferta1)).isEqualTo(10);
        assertThat(catalog.stock.get(oferta2)).isEqualTo(10);
        assertThat(consultas.compra(comprador, orden.compraId()).ordenes().getFirst().estado())
                .isEqualTo("no_retirado_final");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM order_outbox", Integer.class)).isEqualTo(2);
    }

    @Test
    void catalogCaidoYRecuperacionTrasReinicioIncrementanStockUnaSolaVez() throws Exception {
        OrdenResponse orden = crearOrdenVencida(2, 1);
        UUID item1Id = itemPorOferta(orden, oferta1);
        UUID item2Id = itemPorOferta(orden, oferta2);
        UUID key = UUID.randomUUID();
        jdbc.update("DELETE FROM order_outbox");

        String cuerpo = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ordenItemId", item1Id, "decision", "REINGRESAR", "cantidad", 2),
                Map.of("ordenItemId", item2Id, "decision", "REINGRESAR", "cantidad", 1))));

        // Simula caída justo después de que Catalog procesa el primer ítem (respuesta perdida antes del commit de Order).
        catalog.perderRespuestaReingreso = true;
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("OPERACION_PENDIENTE"));

        // Orden aún pendiente de revisión; outbox vacío.
        assertThat(consultas.compra(comprador, orden.compraId()).ordenes().getFirst().estado())
                .isEqualTo("no_retirado_pendiente_revision");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM order_outbox", Integer.class)).isZero();

        // Catalog sigue caído un segundo intento del cliente
        catalog.caido = true;
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isServiceUnavailable());

        // Catalog vuelve y el worker de recuperación tras reinicio retoma la revisión pendiente.
        catalog.caido = false;
        relojActual.set(AHORA.plusSeconds(7210));
        recuperacion.recuperar();

        // El primer ítem se reintentó con la misma idempotencyKey en Catalog: stock nunca se duplica.
        assertThat(catalog.stock.get(oferta1)).isEqualTo(10);
        assertThat(catalog.stock.get(oferta2)).isEqualTo(10);
        assertThat(consultas.compra(comprador, orden.compraId()).ordenes().getFirst().estado())
                .isEqualTo("no_retirado_final");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM order_outbox", Integer.class)).isEqualTo(2);

        // Si el cliente vuelve a enviar con su misma Idempotency-Key, obtiene replay 200.
        mvc.perform(post("/orders/" + orden.ordenId() + "/no-retirado/revisar")
                        .header("Authorization", bearer(cajero, "CAJERO"))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isOk())
                .andExpect(header().string("Idempotency-Replayed", "true"))
                .andExpect(jsonPath("$.orden.estado").value("no_retirado_final"));
    }

    private OrdenResponse crearOrdenPagada(int cant1, int cant2) throws Exception {
        String solicitud = json.writeValueAsString(Map.of("items", List.of(
                Map.of("ofertaId", oferta1, "cantidad", cant1),
                Map.of("ofertaId", oferta2, "cantidad", cant2))));
        MvcResult creada = mvc.perform(post("/compras")
                        .header("Authorization", bearer(comprador, "CLIENTE"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(solicitud))
                .andExpect(status().isCreated())
                .andReturn();
        JsonNode nodo = json.readTree(creada.getResponse().getContentAsString());
        UUID compraId = UUID.fromString(nodo.path("compraId").asString());
        mvc.perform(post("/compras/" + compraId + "/pago")
                        .header("Authorization", bearer(comprador, "CLIENTE"))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"escenario\":\"aprobar\"}"))
                .andExpect(status().isCreated());
        CompraResponse compra = consultas.compra(comprador, compraId);
        return compra.ordenes().getFirst();
    }

    private OrdenResponse crearOrdenVencida(int cant1, int cant2) throws Exception {
        OrdenResponse pagada = crearOrdenPagada(cant1, cant2);
        relojActual.set(AHORA.plusSeconds(7201));
        assertThat(vencimientos.vencer(pagada.ordenId())).isTrue();
        return consultas.compra(comprador, pagada.compraId()).ordenes().getFirst();
    }

    private static UUID itemPorOferta(OrdenResponse orden, UUID ofertaId) {
        return orden.items().stream()
                .filter(i -> i.ofertaId().equals(ofertaId))
                .findFirst()
                .orElseThrow()
                .ordenItemId();
    }

    private static String bearer(UUID usuario, String rol) {
        return "Bearer " + sign(claims().subject(usuario.toString()).claim("role", rol).build(),
                KEYS, JWSAlgorithm.RS256);
    }
}
