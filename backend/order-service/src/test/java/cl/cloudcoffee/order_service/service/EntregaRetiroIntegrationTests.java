package cl.cloudcoffee.order_service.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import cl.cloudcoffee.order_service.dto.CompraResponse;
import cl.cloudcoffee.order_service.messaging.OrderEventJournal;
import cl.cloudcoffee.security.AsignacionNoVerificableException;
import cl.cloudcoffee.security.AsignacionesCafeteria;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.nimbusds.jose.JWSAlgorithm;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * INT2-79: validación del código y entrega única. Misma configuración que {@link RetiroIntegrationTests}
 * para reutilizar su contexto (y su pool de conexiones) en lugar de crear otro.
 */
@SpringBootTest(properties = {"management.tracing.enabled=false", "cloudcoffee.creation.recovery-enabled=false",
        "cloudcoffee.revision.recovery-enabled=false",
        "cloudcoffee.retiro.expiration-enabled=true", "cloudcoffee.retiro.expiration-scan-ms=3600000",
        "cloudcoffee.retiro.encryption-key=" + CredencialesRetiroTest.KEY})
@AutoConfigureMockMvc
@Import(ResultadoPagoIntegrationTests.Config.class)
class EntregaRetiroIntegrationTests extends JwtTestSupport {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired JsonMapper json;
    @Autowired ConsultaComprasService consultas;
    @Autowired ResultadoPagoIntegrationTests.CatalogFake catalog;
    @Autowired VencimientoRetiroService vencimientos;
    @Autowired RecuperacionRetiros recuperacionRetiros;
    @MockitoBean AsignacionesCafeteria asignaciones;
    @MockitoBean Clock clock;
    @MockitoSpyBean OrderEventJournal events;
    final UUID comprador = UUID.randomUUID();
    final UUID cajero = UUID.randomUUID();
    final UUID companero = UUID.randomUUID();
    final UUID otroCajero = UUID.randomUUID();
    final UUID central = UUID.randomUUID();
    final UUID norte = UUID.randomUUID();
    static final Instant AHORA = Instant.parse("2026-11-23T16:00:00Z");
    static final Instant LIMITE = AHORA.plus(Duration.ofHours(2));
    UUID oferta;

    @BeforeEach
    void prepararDatos() {
        when(clock.instant()).thenReturn(AHORA);
        when(clock.getZone()).thenReturn(ZoneOffset.UTC);
        when(asignaciones.cafeteriaDe(any())).thenReturn(Optional.empty());
        when(asignaciones.cafeteriaDe(cajero)).thenReturn(Optional.of(central));
        when(asignaciones.cafeteriaDe(companero)).thenReturn(Optional.of(central));
        when(asignaciones.cafeteriaDe(otroCajero)).thenReturn(Optional.of(norte));
        catalog.reset();
        oferta = catalog.oferta(UUID.randomUUID(), central, 1800, 10);
    }

    @Test
    void validaSinEntregarYEntregaUnaVezConAuditoriaEventosYReplay() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        int antes = eventos(id);

        validar(cajero, codigo).andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.orden.ordenId").value(id.toString()))
                .andExpect(jsonPath("$.orden.estado").value("listo_para_retiro"))
                .andExpect(jsonPath("$.expiraAt").value(LIMITE.toString()));
        assertThat(eventos(id)).isEqualTo(antes);
        assertThat(entregadoPor(id)).isNull();

        when(clock.instant()).thenReturn(AHORA.plusSeconds(90));
        UUID clave = UUID.randomUUID();
        MvcResult entregada = entregar(cajero, id, clave, codigo).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.estado").value("entregado"))
                .andExpect(jsonPath("$.entregadoAt").value(AHORA.plusSeconds(90).toString())).andReturn();
        String respuesta = entregada.getResponse().getContentAsString();
        assertThat(respuesta).doesNotContain(codigo);
        long version = cuerpo(entregada).path("version").asLong();

        assertThat(entregadoPor(id)).isEqualTo(cajero);
        assertThat(jdbc.queryForObject("SELECT entregado_at FROM orden_retiros WHERE orden_id=?", LocalDateTime.class, id))
                .isEqualTo(LocalDateTime.ofInstant(AHORA.plusSeconds(90), ZoneOffset.UTC));
        assertThat(eventos(id)).isEqualTo(antes + 2);
        JsonNode cambio = evento(id, "order.orden.estado-cambiado.v1", "entregado");
        JsonNode entrega = evento(id, "order.orden.entregada.v1", null);
        assertThat(cambio.path("payload").path("estadoAnterior").asString()).isEqualTo("listo_para_retiro");
        assertThat(entrega.path("payload").path("entregadoAt").asString()).isEqualTo(AHORA.plusSeconds(90).toString());
        assertThat(entrega.path("payload").path("version").asLong()).isEqualTo(version);
        assertThat(cambio.path("payload").path("version").asLong()).isEqualTo(version);
        assertThat(entrega.path("eventId").asString()).isNotEqualTo(cambio.path("eventId").asString());
        assertThat(entrega.path("traceId").asString()).matches("[a-f0-9]{32}").isEqualTo(cambio.path("traceId").asString());
        assertThat(jdbc.queryForList("SELECT cuerpo FROM order_outbox WHERE cuerpo LIKE ?", String.class, "%" + id + "%"))
                .noneMatch(c -> c.contains(codigo));
        assertThat(jdbc.queryForList("SELECT cuerpo FROM idempotencia WHERE clave=?", String.class, clave))
                .singleElement().asString().doesNotContain(codigo);

        // Misma intención: mismo resultado sin otro evento (eventId estable). Otra intención: QR_UTILIZADO.
        entregar(cajero, id, clave, codigo).andExpect(status().isOk())
                .andExpect(header().string("Idempotency-Replayed", "true")).andExpect(content().string(respuesta));
        entregar(companero, id, UUID.randomUUID(), codigo).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("QR_UTILIZADO"));
        entregar(cajero, id, UUID.randomUUID(), codigo).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("QR_UTILIZADO"));
        validar(cajero, codigo).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("QR_UTILIZADO"));
        mvc.perform(get("/orders/" + id + "/qr").header("Authorization", bearer(comprador, "CLIENTE", null)))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("QR_UTILIZADO"));
        assertThat(eventos(id)).isEqualTo(antes + 2);
        assertThat(entregadoPor(id)).isEqualTo(cajero);
        // La entrega no vuelve a tocar el stock confirmado al pagar.
        assertThat(catalog.stock.get(oferta)).isEqualTo(9);
        assertThat(catalog.estados()).containsOnly("CONFIRMED");
    }

    @Test
    void mismaClaveConOtroCodigoEsConflictoYUnCodigoInvalidoNoConsumeLaClave() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        UUID clave = UUID.randomUUID();
        entregar(cajero, id, clave, alterado(codigo)).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("QR_INVALIDO"));
        assertThat(registros(clave)).isZero();
        entregar(cajero, id, clave, codigo).andExpect(status().isOk());
        entregar(cajero, id, clave, alterado(codigo)).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
    }

    @Test
    void codigoAlteradoDesconocidoMalformadoODeOtraOrdenEsQrInvalido() throws Exception {
        UUID id = ordenLista();
        UUID otra = ordenLista();
        String codigo = codigo(id);
        String codigoOtra = codigo(otra);
        for (String malo : List.of(alterado(codigo), "A".repeat(43), "corto", codigo + "x", "{\"orden\":\"" + id + "\"}")) {
            validar(cajero, malo).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("QR_INVALIDO"));
            entregar(cajero, id, UUID.randomUUID(), malo).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("QR_INVALIDO"));
        }
        // El token de otra orden no entrega la orden de la URL ni la suya.
        entregar(cajero, id, UUID.randomUUID(), codigoOtra).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("QR_INVALIDO"));
        assertThat(estado(id)).isEqualTo("listo_para_retiro");
        assertThat(estado(otra)).isEqualTo("listo_para_retiro");
        assertThat(entregadoPor(id)).isNull();
        assertThat(entregadoPor(otra)).isNull();
    }

    @Test
    void ordenDeOtraCafeteriaSinAsignacionORolNoPermitidoNoValidanNiEntregan() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        validar(otroCajero, codigo).andExpect(status().isNotFound());
        entregar(otroCajero, id, UUID.randomUUID(), codigo).andExpect(status().isNotFound());
        when(asignaciones.cafeteriaDe(companero)).thenReturn(Optional.empty());
        validar(companero, codigo).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ASIGNACION_NO_AUTORIZADA"));
        entregar(companero, id, UUID.randomUUID(), codigo).andExpect(status().isForbidden());
        when(asignaciones.cafeteriaDe(companero)).thenThrow(new AsignacionNoVerificableException("Auth no disponible", null));
        entregar(companero, id, UUID.randomUUID(), codigo).andExpect(status().isForbidden());
        // El cliente dueño tiene el código, pero el QR no lo autoriza a marcar su entrega.
        for (String rol : List.of("CLIENTE", "ADMIN_CAFETERIA", "SUPER_ADMIN")) {
            UUID usuario = "CLIENTE".equals(rol) ? comprador : cajero;
            mvc.perform(post("/orders/validar-retiro").header("Authorization", bearer(usuario, rol, central))
                    .contentType(MediaType.APPLICATION_JSON).content(cuerpoCodigo(codigo)))
                    .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ROL_NO_PERMITIDO"));
            mvc.perform(post("/orders/" + id + "/entregar").header("Authorization", bearer(usuario, rol, central))
                    .header("Idempotency-Key", UUID.randomUUID()).contentType(MediaType.APPLICATION_JSON)
                    .content(cuerpoCodigo(codigo))).andExpect(status().isForbidden());
        }
        assertThat(estado(id)).isEqualTo("listo_para_retiro");
        assertThat(entregadoPor(id)).isNull();
    }

    @Test
    void vencidoEnElLimiteExactoYValidarNoReservaLaEntrega() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        when(clock.instant()).thenReturn(LIMITE.minusNanos(1));
        validar(cajero, codigo).andExpect(status().isOk());
        when(clock.instant()).thenReturn(LIMITE);
        validar(cajero, codigo).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("QR_VENCIDO"));
        entregar(cajero, id, UUID.randomUUID(), codigo).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("QR_VENCIDO"));
        assertThat(estado(id)).isEqualTo("listo_para_retiro");
        assertThat(entregadoPor(id)).isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"PENDIENTE", "RECHAZADO", "REQUIERE_CONCILIACION"})
    void sinPagoConfirmadoNoValidaNiEntrega(String estadoPago) throws Exception {
        var compra = comprar();
        UUID id = compra.ordenes().getFirst().ordenId();
        preparar(id).andExpect(status().isOk());
        String codigo = codigo(id);
        jdbc.update("UPDATE pagos SET estado=? WHERE compra_id=?", estadoPago, compra.compraId());
        validar(cajero, codigo).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ESTADO_INVALIDO"));
        entregar(cajero, id, UUID.randomUUID(), codigo).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ESTADO_INVALIDO"));
        assertThat(entregadoPor(id)).isNull();
    }

    @Test
    void dosCajerosConcurrentesSoloRegistranUnaEntrega() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        int antes = eventos(id);
        var resultados = concurrentes(() -> entregar(cajero, id, UUID.randomUUID(), codigo).andReturn(),
                () -> entregar(companero, id, UUID.randomUUID(), codigo).andReturn());
        assertThat(resultados.stream().map(r -> r.getResponse().getStatus()).toList()).containsExactlyInAnyOrder(200, 409);
        assertThat(resultados).filteredOn(r -> r.getResponse().getStatus() == 409).singleElement()
                .satisfies(r -> assertThat(r.getResponse().getContentAsString()).contains("QR_UTILIZADO"));
        assertThat(entregadoPor(id)).isIn(cajero, companero);
        assertThat(eventos(id)).isEqualTo(antes + 2);
    }

    @Test
    void mismaClaveConcurrenteReproduceUnUnicoResultado() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        int antes = eventos(id);
        UUID clave = UUID.randomUUID();
        var resultados = concurrentes(() -> entregar(cajero, id, clave, codigo).andReturn(),
                () -> entregar(cajero, id, clave, codigo).andReturn());
        assertThat(resultados).allSatisfy(r -> assertThat(r.getResponse().getStatus()).isEqualTo(200));
        assertThat(resultados.getFirst().getResponse().getContentAsString())
                .isEqualTo(resultados.getLast().getResponse().getContentAsString());
        assertThat(resultados.stream().map(r -> r.getResponse().getHeader("Idempotency-Replayed")).toList())
                .containsExactlyInAnyOrder(null, "true");
        assertThat(eventos(id)).isEqualTo(antes + 2);
    }

    @Test
    void entregasConcurrentesAlVencerNoEntreganNinguna() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        int antes = eventos(id);
        when(clock.instant()).thenReturn(LIMITE);
        var resultados = concurrentes(() -> entregar(cajero, id, UUID.randomUUID(), codigo).andReturn(),
                () -> entregar(companero, id, UUID.randomUUID(), codigo).andReturn());
        assertThat(resultados).allSatisfy(r -> {
            assertThat(r.getResponse().getStatus()).isEqualTo(409);
            assertThat(r.getResponse().getContentAsString()).contains("QR_VENCIDO");
        });
        assertThat(estado(id)).isEqualTo("listo_para_retiro");
        assertThat(entregadoPor(id)).isNull();
        assertThat(eventos(id)).isEqualTo(antes);
    }

    @Test
    void vencePagadaYListaEnElLimiteExactoSinReingresarStockYUnaSolaVez() throws Exception {
        UUID pagada = comprar().ordenes().getFirst().ordenId();
        UUID lista = ordenLista();
        String codigo = codigo(lista);
        int eventosPagada = eventos(pagada);
        int eventosLista = eventos(lista);
        int stockConfirmado = catalog.stock.get(oferta);

        when(clock.instant()).thenReturn(LIMITE.minusNanos(1));
        recuperacionRetiros.recuperar();
        assertThat(estado(pagada)).isEqualTo("pagado");
        assertThat(estado(lista)).isEqualTo("listo_para_retiro");

        when(clock.instant()).thenReturn(LIMITE);
        recuperacionRetiros.recuperar();

        assertThat(estado(pagada)).isEqualTo("no_retirado_pendiente_revision");
        assertThat(estado(lista)).isEqualTo("no_retirado_pendiente_revision");
        assertThat(eventos(pagada)).isEqualTo(eventosPagada + 1);
        assertThat(eventos(lista)).isEqualTo(eventosLista + 1);
        assertThat(evento(pagada, "order.orden.estado-cambiado.v1", "no_retirado_pendiente_revision")
                .path("payload").path("estadoAnterior").asString()).isEqualTo("pagado");
        assertThat(evento(lista, "order.orden.estado-cambiado.v1", "no_retirado_pendiente_revision")
                .path("payload").path("estadoAnterior").asString()).isEqualTo("listo_para_retiro");
        assertThat(catalog.stock.get(oferta)).isEqualTo(stockConfirmado);
        assertThat(catalog.estados()).containsOnly("CONFIRMED");
        validar(cajero, codigo).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("QR_VENCIDO"));
        entregar(cajero, lista, UUID.randomUUID(), codigo).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("QR_VENCIDO"));

        recuperacionRetiros.recuperar();
        assertThat(eventos(pagada)).isEqualTo(eventosPagada + 1);
        assertThat(eventos(lista)).isEqualTo(eventosLista + 1);
    }

    @Test
    void falloDelOutboxRevierteElVencimientoYElSiguienteBarridoLoRecupera() throws Exception {
        UUID id = ordenLista();
        int antes = eventos(id);
        when(clock.instant()).thenReturn(LIMITE);
        OrderEventJournal journal = org.springframework.test.util.AopTestUtils.getUltimateTargetObject(events);
        doThrow(new IllegalStateException("outbox no disponible")).when(journal)
                .append(anyString(), anyMap(), anyString(), any());
        try {
            assertThatThrownBy(() -> vencimientos.vencer(id))
                    .isInstanceOf(IllegalStateException.class).hasMessage("outbox no disponible");
        } finally {
            doCallRealMethod().when(journal).append(anyString(), anyMap(), anyString(), any());
        }

        assertThat(estado(id)).isEqualTo("listo_para_retiro");
        assertThat(eventos(id)).isEqualTo(antes);
        recuperacionRetiros.recuperar();
        assertThat(estado(id)).isEqualTo("no_retirado_pendiente_revision");
        assertThat(eventos(id)).isEqualTo(antes + 1);
    }

    @Test
    void vencimientoYEntregaConcurrentesEnElLimiteSoloConfirmanElVencimiento() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        int antes = eventos(id);
        when(clock.instant()).thenReturn(LIMITE);
        CountDownLatch inicio = new CountDownLatch(1);

        try (var pool = Executors.newFixedThreadPool(2)) {
            var vencer = pool.submit(() -> {
                if (!inicio.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("Sin inicio concurrente");
                return vencimientos.vencer(id);
            });
            var entregar = pool.submit(() -> {
                if (!inicio.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("Sin inicio concurrente");
                return entregar(cajero, id, UUID.randomUUID(), codigo).andReturn();
            });
            inicio.countDown();

            assertThat(vencer.get(30, TimeUnit.SECONDS)).isTrue();
            assertThat(entregar.get(30, TimeUnit.SECONDS).getResponse().getStatus()).isEqualTo(409);
        }

        assertThat(estado(id)).isEqualTo("no_retirado_pendiente_revision");
        assertThat(entregadoPor(id)).isNull();
        assertThat(eventos(id)).isEqualTo(antes + 1);
    }

    @Test
    void falloDelOutboxRevierteLaEntregaCompleta() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        UUID clave = UUID.randomUUID();
        int antes = eventos(id);
        OrderEventJournal journal = org.springframework.test.util.AopTestUtils.getUltimateTargetObject(events);
        doThrow(new IllegalStateException("outbox no disponible")).when(journal).append(anyString(), anyMap(), anyString(), any());
        try {
            entregar(cajero, id, clave, codigo).andExpect(status().isInternalServerError());
        } finally {
            doCallRealMethod().when(journal).append(anyString(), anyMap(), anyString(), any());
        }
        assertThat(estado(id)).isEqualTo("listo_para_retiro");
        assertThat(entregadoPor(id)).isNull();
        assertThat(registros(clave)).isZero();
        assertThat(eventos(id)).isEqualTo(antes);
        entregar(cajero, id, clave, codigo).andExpect(status().isOk());
    }

    @Test
    void validaSesionClaveYCuerpoSinConsumirLaIntencion() throws Exception {
        UUID id = ordenLista();
        String codigo = codigo(id);
        UUID clave = UUID.randomUUID();
        mvc.perform(post("/orders/validar-retiro").contentType(MediaType.APPLICATION_JSON).content(cuerpoCodigo(codigo)))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/orders/" + id + "/entregar").header("Idempotency-Key", clave)
                .contentType(MediaType.APPLICATION_JSON).content(cuerpoCodigo(codigo))).andExpect(status().isUnauthorized());
        mvc.perform(post("/orders/" + id + "/entregar").header("Authorization", bearer(cajero, "CAJERO", central))
                .contentType(MediaType.APPLICATION_JSON).content(cuerpoCodigo(codigo)))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_INVALIDA"));
        for (String cuerpo : List.of("{}", "[]", "{\"codigo\":1}", "{\"codigo\":\"" + codigo + "\",\"estado\":\"entregado\"}", "no-json")) {
            mvc.perform(post("/orders/" + id + "/entregar").header("Authorization", bearer(cajero, "CAJERO", central))
                    .header("Idempotency-Key", clave).contentType(MediaType.APPLICATION_JSON).content(cuerpo))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("SOLICITUD_INVALIDA"));
        }
        mvc.perform(post("/orders/" + id + "/entregar").header("Authorization", bearer(cajero, "CAJERO", central))
                .header("Idempotency-Key", clave).contentType(MediaType.TEXT_PLAIN).content(codigo))
                .andExpect(status().isUnsupportedMediaType());
        assertThat(registros(clave)).isZero();
        entregar(cajero, id, clave, codigo).andExpect(status().isOk());
    }

    private interface Llamada { MvcResult ejecutar() throws Exception; }

    private List<MvcResult> concurrentes(Llamada primera, Llamada segunda) throws Exception {
        CountDownLatch inicio = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var futuros = List.of(primera, segunda).stream().map(llamada -> pool.submit(() -> {
                if (!inicio.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("Sin inicio concurrente");
                return llamada.ejecutar();
            })).toList();
            inicio.countDown();
            return List.of(futuros.getFirst().get(30, TimeUnit.SECONDS), futuros.getLast().get(30, TimeUnit.SECONDS));
        }
    }

    private UUID ordenLista() throws Exception {
        UUID id = comprar().ordenes().getFirst().ordenId();
        preparar(id).andExpect(status().isOk());
        return id;
    }

    private CompraResponse comprar() throws Exception {
        String solicitud = json.writeValueAsString(Map.of("items", List.of(Map.of("ofertaId", oferta, "cantidad", 1))));
        var creada = mvc.perform(post("/compras").header("Authorization", bearer(comprador, "CLIENTE", null))
                .header("Idempotency-Key", UUID.randomUUID()).contentType(MediaType.APPLICATION_JSON).content(solicitud))
                .andExpect(status().isCreated()).andReturn();
        UUID id = UUID.fromString(cuerpo(creada).path("compraId").asString());
        mvc.perform(post("/compras/" + id + "/pago").header("Authorization", bearer(comprador, "CLIENTE", null))
                .header("Idempotency-Key", UUID.randomUUID()).contentType(MediaType.APPLICATION_JSON)
                .content("{\"escenario\":\"aprobar\"}")).andExpect(status().isCreated());
        return consultas.compra(comprador, id);
    }

    private ResultActions preparar(UUID orden) throws Exception {
        return mvc.perform(post("/orders/" + orden + "/listo").header("Authorization", bearer(cajero, "CAJERO", central))
                .header("Idempotency-Key", UUID.randomUUID()));
    }

    private String codigo(UUID orden) throws Exception {
        return cuerpo(mvc.perform(get("/orders/" + orden + "/qr").header("Authorization", bearer(comprador, "CLIENTE", null)))
                .andExpect(status().isOk()).andReturn()).path("codigo").asString();
    }

    private ResultActions validar(UUID usuario, String codigo) throws Exception {
        // El claim norte no reemplaza la asignación persistida.
        return mvc.perform(post("/orders/validar-retiro").header("Authorization", bearer(usuario, "CAJERO", norte))
                .contentType(MediaType.APPLICATION_JSON).content(cuerpoCodigo(codigo)));
    }

    private ResultActions entregar(UUID usuario, UUID orden, UUID clave, String codigo) throws Exception {
        return mvc.perform(post("/orders/" + orden + "/entregar").header("Authorization", bearer(usuario, "CAJERO", norte))
                .header("Idempotency-Key", clave).contentType(MediaType.APPLICATION_JSON).content(cuerpoCodigo(codigo)));
    }

    private String cuerpoCodigo(String codigo) {
        return json.writeValueAsString(Map.of("codigo", codigo));
    }

    private static String alterado(String codigo) {
        char ultimo = codigo.charAt(codigo.length() - 1);
        return codigo.substring(0, codigo.length() - 1) + (ultimo == 'A' ? 'B' : 'A');
    }

    private JsonNode cuerpo(MvcResult respuesta) throws Exception {
        return json.readTree(respuesta.getResponse().getContentAsString());
    }

    private JsonNode evento(UUID orden, String tipo, String contiene) {
        var cuerpos = jdbc.queryForList("SELECT cuerpo FROM order_outbox WHERE event_type=? AND cuerpo LIKE ?",
                String.class, tipo, "%" + orden + "%").stream()
                .filter(c -> contiene == null || c.contains("\"estado\":\"" + contiene + "\"")).toList();
        assertThat(cuerpos).hasSize(1);
        return json.readTree(cuerpos.getFirst());
    }

    private String estado(UUID orden) {
        return consultas.orden(comprador, orden).estado();
    }

    private UUID entregadoPor(UUID orden) {
        return jdbc.queryForObject("SELECT entregado_por FROM orden_retiros WHERE orden_id=?", UUID.class, orden);
    }

    private int registros(UUID clave) {
        return jdbc.queryForObject("SELECT count(*) FROM idempotencia WHERE clave=?", Integer.class, clave);
    }

    private int eventos(UUID orden) {
        return jdbc.queryForObject("SELECT count(*) FROM order_outbox WHERE cuerpo LIKE ?", Integer.class, "%" + orden + "%");
    }

    private static String bearer(UUID usuario, String rol, UUID cafeteria) {
        var claims = claims().subject(usuario.toString()).claim("role", rol);
        if (cafeteria != null && ("CAJERO".equals(rol) || "ADMIN_CAFETERIA".equals(rol))) {
            claims.claim("cafeteriaId", cafeteria.toString());
        }
        return "Bearer " + sign(claims.build(), KEYS, JWSAlgorithm.RS256);
    }
}
