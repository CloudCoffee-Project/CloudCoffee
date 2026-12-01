package cl.cloudcoffee.order_service.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cl.cloudcoffee.order_service.creacion.CatalogoCompras;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.nimbusds.jose.JWSAlgorithm;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.json.JsonMapper;

/** INT2-83: caídas controladas de Catalog en los 5 puntos críticos y recuperación durable. */
@SpringBootTest(properties = {
        "management.tracing.enabled=false",
        "cloudcoffee.payment.provider=simulado",
        "cloudcoffee.creation.recovery-enabled=false",
        "cloudcoffee.creation.publish-enabled=false",
        "cloudcoffee.revision.recovery-enabled=false",
        "cloudcoffee.pagos.recovery-enabled=false",
        "cloudcoffee.pagos.consumer-enabled=false"
})
@AutoConfigureMockMvc
class CompensacionFallosIntegrationTests extends JwtTestSupport {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired JsonMapper json;
    @Autowired FaultCatalogFake catalog;
    @Autowired ResultadoPagoService resultados;

    private UUID cliente;
    private UUID ofertaCentral;
    private UUID ofertaBiblioteca;

    @BeforeEach
    void preparar() {
        catalog.reset();
        cliente = UUID.randomUUID();
        UUID campus = UUID.randomUUID();
        ofertaCentral = catalog.oferta(campus, UUID.randomUUID(), 1500, 10);
        ofertaBiblioteca = catalog.oferta(campus, UUID.randomUUID(), 1300, 10);
    }

    @Test
    void caidaAntesYDuranteReservaSeRecuperaConMismaIdempotencyKeySinDobleDescuento() throws Exception {
        UUID key = UUID.randomUUID();
        String cuerpo = body(ofertaCentral, 2, ofertaBiblioteca, 1);

        // 1) Caída antes de consultar precios (cotizar).
        catalog.caerAlCotizar.set(true);
        mvc.perform(post("/compras")
                        .header("Authorization", bearer(cliente))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isServiceUnavailable());
        assertThat(catalog.stock.get(ofertaCentral)).isEqualTo(10);
        assertThat(catalog.stock.get(ofertaBiblioteca)).isEqualTo(10);

        // 2) Caída después de consultar precios, durante la reserva de la segunda cafetería.
        catalog.caerEnReservaN.set(2);
        mvc.perform(post("/compras")
                        .header("Authorization", bearer(cliente))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isServiceUnavailable());
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM creacion_compras WHERE clave = ? AND fase <> 'TERMINADA'",
                Integer.class, key)).isEqualTo(1);
        assertThat(catalog.stock.get(ofertaCentral) + catalog.stock.get(ofertaBiblioteca)).isIn(18, 19);

        // 3) Recuperación con la misma Idempotency-Key: completa sin volver a descontar Central.
        var res = mvc.perform(post("/compras")
                        .header("Authorization", bearer(cliente))
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cuerpo))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.estado").value("pendiente_pago"))
                .andReturn();
        assertThat(catalog.stock.get(ofertaCentral)).isEqualTo(8);
        assertThat(catalog.stock.get(ofertaBiblioteca)).isEqualTo(9);
        assertThat(json.readTree(res.getResponse().getContentAsString()).path("ordenes")).hasSize(2);
    }

    @Test
    void caidaDuranteCompensacionYConfirmacionDePagoSeRecuperanUnaSolaVez() throws Exception {
        // 4) Caída de Catalog durante compensación (1ra reserva ok -> 2da falla -> falla liberar 1ra -> reintento libera una vez).
        UUID campus = UUID.randomUUID();
        UUID cafeteria = UUID.randomUUID();
        UUID ofertaA = catalog.oferta(campus, cafeteria, 1500, 10);
        UUID ofertaB = catalog.oferta(campus, cafeteria, 1300, 10);
        UUID keyComp = UUID.randomUUID();
        catalog.rechazarReservaN.set(2);
        catalog.caerAlLiberar.set(true);
        mvc.perform(post("/compras")
                        .header("Authorization", bearer(cliente))
                        .header("Idempotency-Key", keyComp)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(ofertaA, 2, ofertaB, 1)))
                .andExpect(status().isServiceUnavailable());
        assertThat(catalog.stock.get(ofertaA) + catalog.stock.get(ofertaB)).isIn(18, 19);

        mvc.perform(post("/compras")
                        .header("Authorization", bearer(cliente))
                        .header("Idempotency-Key", keyComp)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(ofertaA, 2, ofertaB, 1)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.estado").value("revision_requerida"));
        assertThat(catalog.stock.get(ofertaA)).isEqualTo(10);
        assertThat(catalog.stock.get(ofertaB)).isEqualTo(10);
        assertThat(catalog.liberaciones.get()).isEqualTo(1);

        // 5) Compra válida + caída entre pago aprobado de Order y confirmación en Catalog -> recuperación durable.
        catalog.rechazarReservaN.set(0);
        var compraRes = mvc.perform(post("/compras")
                        .header("Authorization", bearer(cliente))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(ofertaCentral, 2, ofertaBiblioteca, 1)))
                .andExpect(status().isCreated())
                .andReturn();
        UUID compraId = UUID.fromString(json.readTree(compraRes.getResponse().getContentAsString()).path("compraId").asString());

        catalog.caerAlConfirmar.set(true);
        var pagoRes = mvc.perform(post("/compras/{id}/pago", compraId)
                        .header("Authorization", bearer(cliente))
                        .header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"escenario\":\"aprobar\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.estado").value("pendiente"))
                .andExpect(jsonPath("$.motivo").value("procesando_stock"))
                .andReturn();
        UUID pagoId = UUID.fromString(json.readTree(pagoRes.getResponse().getContentAsString()).path("pagoId").asString());

        // Catalog vuelve y RecuperacionPagos / resolverAprobacion completa la confirmación una sola vez.
        catalog.caerAlConfirmar.set(false);
        assertThat(resultados.resolverAprobacion(pagoId)).isTrue();
        assertThat(resultados.resolverAprobacion(pagoId)).isFalse();
        assertThat(jdbc.queryForObject("SELECT estado FROM compras WHERE id = ?", String.class, compraId))
                .isEqualTo("PAGADO");
        assertThat(catalog.stock.get(ofertaCentral)).isEqualTo(8);
        assertThat(catalog.stock.get(ofertaBiblioteca)).isEqualTo(9);
        assertThat(catalog.confirmaciones.get()).isEqualTo(2);
    }

    private String body(UUID o1, int c1, UUID o2, int c2) {
        return "{\"items\":[{\"ofertaId\":\"" + o1 + "\",\"cantidad\":" + c1 + "},"
                + "{\"ofertaId\":\"" + o2 + "\",\"cantidad\":" + c2 + "}]}";
    }

    private String bearer(UUID userId) {
        return "Bearer " + sign(claims().subject(userId.toString()).claim("role", "CLIENTE").build(),
                KEYS, JWSAlgorithm.RS256);
    }

    @TestConfiguration
    static class Config {
        @Bean @Primary FaultCatalogFake faultCatalogFake() { return new FaultCatalogFake(); }
    }

    static class FaultCatalogFake implements CatalogoCompras {
        final Map<UUID, Oferta> ofertas = new ConcurrentHashMap<>();
        final Map<UUID, Integer> stock = new ConcurrentHashMap<>();
        final Map<String, Reserva> reservas = new ConcurrentHashMap<>();
        final AtomicBoolean caerAlCotizar = new AtomicBoolean();
        final AtomicInteger caerEnReservaN = new AtomicInteger();
        final AtomicBoolean caerAlLiberar = new AtomicBoolean();
        final AtomicBoolean caerAlConfirmar = new AtomicBoolean();
        final AtomicInteger liberaciones = new AtomicInteger();
        final AtomicInteger confirmaciones = new AtomicInteger();
        final AtomicInteger llamadasReserva = new AtomicInteger();
        final AtomicInteger rechazarReservaN = new AtomicInteger();

        void reset() {
            ofertas.clear(); stock.clear(); reservas.clear();
            caerAlCotizar.set(false); caerEnReservaN.set(0);
            caerAlLiberar.set(false); caerAlConfirmar.set(false);
            liberaciones.set(0); confirmaciones.set(0); llamadasReserva.set(0);
            rechazarReservaN.set(0);
        }

        UUID oferta(UUID campus, UUID cafeteria, long precio, int cantidad) {
            UUID id = UUID.randomUUID();
            ofertas.put(id, new Oferta(id, UUID.randomUUID(), "Café", cafeteria, "Cafetería", campus, BigDecimal.valueOf(precio)));
            stock.put(id, cantidad);
            return id;
        }

        @Override
        public List<Oferta> cotizar(List<UUID> ids) {
            if (caerAlCotizar.getAndSet(false)) throw new NoDisponible();
            return ids.stream().map(ofertas::get).toList();
        }

        @Override
        public synchronized Reserva reservar(UUID orden, UUID oferta, int cantidad, UUID intento, Instant vence, BigDecimal precio) {
            int llamada = llamadasReserva.incrementAndGet();
            int target = caerEnReservaN.get();
            if (target > 0 && llamada == target) {
                caerEnReservaN.set(0);
                throw new NoDisponible();
            }
            String key = orden + ":" + oferta + ":" + intento;
            if (reservas.containsKey(key)) return reservas.get(key);
            int rejectTarget = rechazarReservaN.get();
            if (rejectTarget > 0 && llamada == rejectTarget) {
                throw new Rechazo("STOCK_NO_DISPONIBLE");
            }
            stock.compute(oferta, (id, n) -> n - cantidad);
            Reserva r = new Reserva(UUID.randomUUID(), orden, oferta, intento, cantidad, "RESERVED", Instant.now(), vence);
            reservas.put(key, r);
            return r;
        }

        @Override
        public synchronized boolean confirmar(UUID id) {
            if (caerAlConfirmar.get()) throw new NoDisponible();
            for (var entry : reservas.entrySet()) {
                Reserva r = entry.getValue();
                if (r.reservationId().equals(id) && r.status().equals("RESERVED")) {
                    confirmaciones.incrementAndGet();
                    entry.setValue(new Reserva(id, r.orderId(), r.offerId(), r.attemptId(), r.quantity(), "CONFIRMED", r.reservedAt(), r.expiresAt()));
                }
            }
            return true;
        }

        @Override
        public synchronized void liberar(UUID id) {
            if (caerAlLiberar.getAndSet(false)) throw new NoDisponible();
            for (var entry : reservas.entrySet()) {
                Reserva r = entry.getValue();
                if (r.reservationId().equals(id) && r.status().equals("RESERVED")) {
                    stock.compute(r.offerId(), (oferta, n) -> n + r.quantity());
                    liberaciones.incrementAndGet();
                    entry.setValue(new Reserva(id, r.orderId(), r.offerId(), r.attemptId(), r.quantity(), "RELEASED", r.reservedAt(), r.expiresAt()));
                }
            }
        }

        @Override
        public void reingresar(UUID ordenId, UUID ofertaId, UUID actorId, UUID idempotencyKey, int cantidad, String nota) {}
    }
}
