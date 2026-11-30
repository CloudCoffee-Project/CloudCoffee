package cl.cloudcoffee.order_service.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import cl.cloudcoffee.order_service.messaging.OrderEventJournal;
import cl.cloudcoffee.order_service.repository.PagoRepository;
import cl.cloudcoffee.security.AsignacionesCafeteria;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.nimbusds.jose.JWSAlgorithm;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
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
 * INT2-87: manipulación y replay del pago simulado y del retiro, de punta a punta. El servidor fija importe,
 * moneda y propietario; el escenario es la única decisión del cliente. Reutiliza los fixtures de INT2-77
 * ({@link ResultadoPagoIntegrationTests.CatalogFake}) y la configuración de {@link RetiroIntegrationTests}
 * (mismo contexto de Spring). La recuperación operacional (Catalog caído, compensaciones) es de INT2-83.
 */
@SpringBootTest(properties = {"management.tracing.enabled=false", "cloudcoffee.creation.recovery-enabled=false",
        "cloudcoffee.revision.recovery-enabled=false",
        "cloudcoffee.retiro.encryption-key=" + CredencialesRetiroTest.KEY})
@AutoConfigureMockMvc
@Import(ResultadoPagoIntegrationTests.Config.class)
class ManipulacionPagoSimuladoTests extends JwtTestSupport {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired JsonMapper json;
    @Autowired ConsultaComprasService consultas;
    @Autowired ResultadoPagoIntegrationTests.CatalogFake catalog;
    @Autowired ResultadoPagoService resultados;
    @Autowired PagoRepository pagos;
    @MockitoBean AsignacionesCafeteria asignaciones;
    @MockitoBean Clock clock;
    @MockitoSpyBean OrderEventJournal events;

    static final Instant AHORA = Instant.parse("2026-11-23T16:00:00Z");
    static final long PRECIO = 1800;
    final UUID comprador = UUID.randomUUID();
    final UUID otroComprador = UUID.randomUUID();
    final UUID cajero = UUID.randomUUID();
    final UUID central = UUID.randomUUID();
    UUID oferta;

    @BeforeEach
    void preparar() {
        when(clock.instant()).thenReturn(AHORA);
        when(clock.getZone()).thenReturn(ZoneOffset.UTC);
        when(asignaciones.cafeteriaDe(any())).thenReturn(Optional.empty());
        when(asignaciones.cafeteriaDe(cajero)).thenReturn(Optional.of(central));
        catalog.reset();
        oferta = catalog.oferta(UUID.randomUUID(), central, PRECIO, 10);
    }

    // ------------------------------------------------------------------ el servidor fija importe y propietario

    @ParameterizedTest(name = "crear compra con {0} es rechazado")
    @ValueSource(strings = {
            "{\"items\":[{\"ofertaId\":\"%s\",\"cantidad\":2}],\"montoTotal\":1}",
            "{\"items\":[{\"ofertaId\":\"%s\",\"cantidad\":2}],\"moneda\":\"USD\"}",
            "{\"items\":[{\"ofertaId\":\"%s\",\"cantidad\":2}],\"clienteId\":\"00000000-0000-4000-8000-000000000001\"}",
            "{\"items\":[{\"ofertaId\":\"%s\",\"cantidad\":2}],\"estado\":\"pagado\"}",
            "{\"items\":[{\"ofertaId\":\"%s\",\"cantidad\":2,\"precioUnitario\":1}]}",
            "{\"items\":[{\"ofertaId\":\"%s\",\"cantidad\":-2}]}",
            "{\"items\":[{\"ofertaId\":\"%s\",\"cantidad\":2.5}]}"})
    void crearCompraNoAceptaImporteMonedaEstadoNiPropietarioDelCliente(String plantilla) throws Exception {
        UUID clave = UUID.randomUUID();
        mvc.perform(post("/compras").header("Authorization", bearer(comprador, "CLIENTE")).header("Idempotency-Key", clave)
                .contentType(MediaType.APPLICATION_JSON).content(plantilla.formatted(oferta)))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("SOLICITUD_INVALIDA"));
        assertThat(catalog.stock.get(oferta)).isEqualTo(10);
        assertThat(comprasDe(comprador)).isZero();
        // El rechazo no consume la clave: la misma intención con un cuerpo válido se crea.
        crear(clave, 2).andExpect(status().isCreated());
    }

    @Test
    void elImporteLaMonedaYElPropietarioDelPagoLosFijaElServidor() throws Exception {
        UUID compra = compraCreada(2);
        String manipulado = """
                {"escenario":"aprobar","montoTotal":1,"moneda":"USD","estado":"aprobado",
                 "clienteId":"%s","compraId":"%s"}""".formatted(otroComprador, UUID.randomUUID());
        pagar(compra, comprador, UUID.randomUUID(), manipulado).andExpect(status().isBadRequest());
        assertThat(pagos.existsByCompraId(compra)).isFalse();

        pagar(compra, comprador, UUID.randomUUID(), escenario("aprobar")).andExpect(status().isCreated())
                .andExpect(jsonPath("$.montoTotal").value(2 * PRECIO))
                .andExpect(jsonPath("$.moneda").value("CLP"))
                .andExpect(jsonPath("$.estado").value("aprobado"));
        JsonNode evento = eventosPago(compra).getLast();
        assertThat(evento.at("/payload/clienteId").asString()).isEqualTo(comprador.toString());
        assertThat(evento.at("/payload/montoTotal").asLong()).isEqualTo(2 * PRECIO);
        assertThat(evento.at("/payload/moneda").asString()).isEqualTo("CLP");
        assertThat(evento.at("/payload/simulado").asBoolean()).isTrue();
    }

    @ParameterizedTest(name = "escenario {0} es rechazado sin crear pago")
    @ValueSource(strings = {"{\"escenario\":\"APROBAR\"}", "{\"escenario\":\"aprobado\"}", "{\"escenario\":\"approve\"}",
            "{\"escenario\":\"\"}", "{\"escenario\":null}", "{\"escenario\":1}", "{\"escenario\":[\"aprobar\"]}",
            "{}", "[]", "no-json", "{\"escenario\":\"aprobar\",\"tarjeta\":\"4111111111111111\"}"})
    void escenariosInvalidosNoCreanPagoNiConsumenLaClave(String cuerpo) throws Exception {
        UUID compra = compraCreada(1);
        UUID clave = UUID.randomUUID();
        int eventos = eventos(compra).size();
        pagar(compra, comprador, clave, cuerpo).andExpect(status().isBadRequest());
        assertThat(pagos.existsByCompraId(compra)).isFalse();
        assertThat(catalog.estados()).containsOnly("RESERVED");
        assertThat(eventos(compra)).hasSize(eventos);
        pagar(compra, comprador, clave, escenario("rechazar")).andExpect(status().isCreated());
    }

    @Test
    void ningunOtroRolNiOtroCompradorPagaNiOperaElRetiroAjeno() throws Exception {
        UUID compra = compraCreada(1);
        for (String rol : List.of("CAJERO", "ADMIN_CAFETERIA", "SUPER_ADMIN")) {
            pagar(compra, cajero, UUID.randomUUID(), escenario("aprobar"), rol).andExpect(status().isForbidden());
        }
        pagar(compra, otroComprador, UUID.randomUUID(), escenario("aprobar")).andExpect(status().isNotFound());
        assertThat(pagos.existsByCompraId(compra)).isFalse();

        pagar(compra, comprador, UUID.randomUUID(), escenario("aprobar")).andExpect(status().isCreated());
        UUID orden = orden(compra);
        // El comprador no prepara ni entrega su propia orden, aunque tenga el código.
        mvc.perform(post("/orders/" + orden + "/listo").header("Authorization", bearer(comprador, "CLIENTE"))
                .header("Idempotency-Key", UUID.randomUUID())).andExpect(status().isForbidden());
        preparar(orden).andExpect(status().isOk());
        String codigo = codigo(orden);
        mvc.perform(post("/orders/" + orden + "/entregar").header("Authorization", bearer(comprador, "CLIENTE"))
                .header("Idempotency-Key", UUID.randomUUID()).contentType(MediaType.APPLICATION_JSON)
                .content("{\"codigo\":\"" + codigo + "\"}")).andExpect(status().isForbidden());
        assertThat(consultas.orden(comprador, orden).estado()).isEqualTo("listo_para_retiro");
    }

    // ------------------------------------------------------------------ idempotencia

    @Test
    void claveObligatoriaYReplayDeLaCreacionSinReservarDosVeces() throws Exception {
        mvc.perform(post("/compras").header("Authorization", bearer(comprador, "CLIENTE"))
                .contentType(MediaType.APPLICATION_JSON).content(items(1))).andExpect(status().isBadRequest());
        mvc.perform(post("/compras").header("Authorization", bearer(comprador, "CLIENTE")).header("Idempotency-Key", "abc")
                .contentType(MediaType.APPLICATION_JSON).content(items(1))).andExpect(status().isBadRequest());
        assertThat(comprasDe(comprador)).isZero();

        UUID clave = UUID.randomUUID();
        MvcResult primera = crear(clave, 2).andExpect(status().isCreated()).andReturn();
        crear(clave, 2).andExpect(status().isCreated()).andExpect(header().string("Idempotency-Replayed", "true"))
                .andExpect(content().string(primera.getResponse().getContentAsString()));
        crear(clave, 3).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        assertThat(comprasDe(comprador)).isEqualTo(1);
        assertThat(catalog.stock.get(oferta)).isEqualTo(8);
        assertThat(catalog.reservas).hasSize(1);
    }

    @Test
    void replayDelPagoNoRepiteEfectosYOtraCargaEntraEnConflicto() throws Exception {
        UUID compra = compraCreada(1);
        mvc.perform(post("/compras/" + compra + "/pago").header("Authorization", bearer(comprador, "CLIENTE"))
                .contentType(MediaType.APPLICATION_JSON).content(escenario("aprobar"))).andExpect(status().isBadRequest());
        assertThat(pagos.existsByCompraId(compra)).isFalse();

        UUID clave = UUID.randomUUID();
        MvcResult primera = pagar(compra, comprador, clave, escenario("aprobar")).andExpect(status().isCreated()).andReturn();
        int eventos = eventos(compra).size();
        pagar(compra, comprador, clave, escenario("aprobar")).andExpect(status().isCreated())
                .andExpect(header().string("Idempotency-Replayed", "true"))
                .andExpect(content().string(primera.getResponse().getContentAsString()));
        pagar(compra, comprador, clave, escenario("rechazar")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        pagar(compra, comprador, UUID.randomUUID(), escenario("rechazar")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PAGO_YA_INICIADO"));
        assertThat(eventos(compra)).hasSize(eventos);
        assertThat(catalog.confirmaciones).hasSize(1);
        assertThat(catalog.stock.get(oferta)).isEqualTo(9);
        assertThat(consultas.compra(comprador, compra).estado()).isEqualTo("pagado");
    }

    // ------------------------------------------------------------------ resultados repetidos y desordenados

    @Test
    void aprobacionRepetidaODesordenadaNoDuplicaStockPagoNiEventos() throws Exception {
        UUID compra = compraCreada(1);
        catalog.caido = true;
        UUID pago = id(pagar(compra, comprador, UUID.randomUUID(), escenario("aprobar"))
                .andExpect(jsonPath("$.estado").value("pendiente")).andReturn(), "pagoId");
        catalog.caido = false;

        assertThat(resultados.resolverAprobacion(pago)).isTrue();
        int eventos = eventos(compra).size();
        long version = pagos.findById(pago).orElseThrow().getVersion();
        // La misma aprobación otra vez, y un vencimiento que llega después de aprobar.
        assertThat(resultados.resolverAprobacion(pago)).isFalse();
        when(clock.instant()).thenReturn(AHORA.plus(Duration.ofHours(1)));
        resultados.vencerPendiente(pago);

        assertThat(pagos.findById(pago).orElseThrow().getVersion()).isEqualTo(version);
        assertThat(consultas.compra(comprador, compra).pago().estado()).isEqualTo("aprobado");
        assertThat(eventos(compra)).hasSize(eventos);
        assertThat(catalog.confirmaciones).hasSize(1);
        assertThat(catalog.liberadas).isEmpty();
        assertThat(catalog.stock.get(oferta)).isEqualTo(9);
    }

    @Test
    void unaAprobacionTardiaNoReviveUnPagoVencidoNiLiberaDosVeces() throws Exception {
        UUID compra = compraCreada(1);
        UUID pago = id(pagar(compra, comprador, UUID.randomUUID(), escenario("pendiente"))
                .andExpect(status().isCreated()).andReturn(), "pagoId");
        when(clock.instant()).thenReturn(AHORA.plus(Duration.ofHours(1)));

        resultados.vencerPendiente(pago);
        int eventos = eventos(compra).size();
        resultados.vencerPendiente(pago);
        assertThat(resultados.resolverAprobacion(pago)).isFalse();
        pagar(compra, comprador, UUID.randomUUID(), escenario("aprobar")).andExpect(status().isConflict());

        var actual = consultas.compra(comprador, compra);
        assertThat(actual.pago().estado()).isEqualTo("rechazado");
        assertThat(actual.estado()).isEqualTo("cancelado");
        assertThat(eventos(compra)).hasSize(eventos);
        assertThat(catalog.confirmaciones).isEmpty();
        assertThat(catalog.liberadas).hasSize(1);
        assertThat(catalog.stock.get(oferta)).isEqualTo(10);
    }

    @Test
    void qrReutilizadoNoDuplicaEntregaNiStock() throws Exception {
        UUID compra = compraCreada(1);
        pagar(compra, comprador, UUID.randomUUID(), escenario("aprobar")).andExpect(status().isCreated());
        UUID orden = orden(compra);
        preparar(orden).andExpect(status().isOk());
        String codigo = codigo(orden);
        entregar(orden, UUID.randomUUID(), codigo).andExpect(status().isOk());
        int eventos = eventos(compra).size();

        for (int i = 0; i < 3; i++) {
            entregar(orden, UUID.randomUUID(), codigo).andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("QR_UTILIZADO"));
        }
        assertThat(eventos(compra)).hasSize(eventos);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM order_outbox WHERE event_type='order.orden.entregada.v1' "
                + "AND cuerpo LIKE ?", Integer.class, "%" + orden + "%")).isEqualTo(1);
        assertThat(catalog.confirmaciones).hasSize(1);
        assertThat(catalog.stock.get(oferta)).isEqualTo(9);
    }

    // ------------------------------------------------------------------ sin stock confirmado no hay retiro

    @Test
    void unaAprobacionSinStockConfirmadoNoHabilitaElRetiro() throws Exception {
        UUID compra = compraCreada(1);
        catalog.caido = true;
        pagar(compra, comprador, UUID.randomUUID(), escenario("aprobar"))
                .andExpect(jsonPath("$.estado").value("pendiente")).andExpect(jsonPath("$.motivo").value("procesando_stock"));
        UUID orden = orden(compra);
        preparar(orden).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ESTADO_INVALIDO"));
        mvc.perform(get("/orders/" + orden + "/qr").header("Authorization", bearer(comprador, "CLIENTE")))
                .andExpect(status().isConflict());

        // Ni siquiera marcando el pago como aprobado en la base: la orden no pasó a pagado.
        jdbc.update("UPDATE pagos SET estado='APROBADO' WHERE compra_id=?", compra);
        preparar(orden).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ESTADO_INVALIDO"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM orden_retiros WHERE orden_id=?", Integer.class, orden)).isZero();
        assertThat(catalog.estados()).containsOnly("RESERVED");
    }

    // ------------------------------------------------------------------ consultas ajenas y acceso interno

    @Test
    void consultasAjenasYAccesoInternoSinCredencialNoRevelanDatos() throws Exception {
        UUID compra = compraCreada(2);
        pagar(compra, comprador, UUID.randomUUID(), escenario("aprobar")).andExpect(status().isCreated());
        UUID orden = orden(compra);
        preparar(orden).andExpect(status().isOk());

        for (String path : List.of("/compras/" + compra, "/compras/" + compra + "/pago", "/orders/" + orden,
                "/orders/" + orden + "/qr", "/orders/" + orden + "/boleta")) {
            MvcResult ajena = mvc.perform(get(path).header("Authorization", bearer(otroComprador, "CLIENTE")))
                    .andExpect(status().isNotFound()).andReturn();
            assertThat(ajena.getResponse().getContentAsString()).as(path)
                    .doesNotContain(String.valueOf(2 * PRECIO), comprador.toString(), "Central", "codigo", "montoTotal");
        }
        mvc.perform(get("/compras").header("Authorization", bearer(otroComprador, "CLIENTE")))
                .andExpect(jsonPath("$.totalElements").value(0));

        String interna = "/internal/servicios/compras/usuarios/" + comprador + "/en-curso";
        for (MvcResult sinCredencial : List.of(mvc.perform(get(interna)).andReturn(),
                mvc.perform(get(interna).header("Authorization", bearer(comprador, "CLIENTE"))).andReturn())) {
            assertThat(sinCredencial.getResponse().getStatus()).isIn(401, 403);
            // Solo un Problem Details: ningún conteo ni dato del usuario consultado.
            assertThat(json.readTree(sinCredencial.getResponse().getContentAsString()).propertyNames())
                    .isSubsetOf("type", "title", "status", "detail", "instance", "timestamp", "code", "traceId");
        }
    }

    // ------------------------------------------------------------------ utilidades

    private UUID compraCreada(int cantidad) throws Exception {
        return id(crear(UUID.randomUUID(), cantidad).andExpect(status().isCreated()).andReturn(), "compraId");
    }

    private ResultActions crear(UUID clave, int cantidad) throws Exception {
        return mvc.perform(post("/compras").header("Authorization", bearer(comprador, "CLIENTE")).header("Idempotency-Key", clave)
                .contentType(MediaType.APPLICATION_JSON).content(items(cantidad)));
    }

    private String items(int cantidad) {
        return "{\"items\":[{\"ofertaId\":\"" + oferta + "\",\"cantidad\":" + cantidad + "}]}";
    }

    private static String escenario(String escenario) {
        return "{\"escenario\":\"" + escenario + "\"}";
    }

    private ResultActions pagar(UUID compra, UUID usuario, UUID clave, String cuerpo) throws Exception {
        return pagar(compra, usuario, clave, cuerpo, "CLIENTE");
    }

    private ResultActions pagar(UUID compra, UUID usuario, UUID clave, String cuerpo, String rol) throws Exception {
        return mvc.perform(post("/compras/" + compra + "/pago").header("Authorization", bearer(usuario, rol))
                .header("Idempotency-Key", clave).contentType(MediaType.APPLICATION_JSON).content(cuerpo));
    }

    private ResultActions preparar(UUID orden) throws Exception {
        return mvc.perform(post("/orders/" + orden + "/listo").header("Authorization", bearer(cajero, "CAJERO"))
                .header("Idempotency-Key", UUID.randomUUID()));
    }

    private ResultActions entregar(UUID orden, UUID clave, String codigo) throws Exception {
        return mvc.perform(post("/orders/" + orden + "/entregar").header("Authorization", bearer(cajero, "CAJERO"))
                .header("Idempotency-Key", clave).contentType(MediaType.APPLICATION_JSON)
                .content("{\"codigo\":\"" + codigo + "\"}"));
    }

    private String codigo(UUID orden) throws Exception {
        return json.readTree(mvc.perform(get("/orders/" + orden + "/qr").header("Authorization", bearer(comprador, "CLIENTE")))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).path("codigo").asString();
    }

    private UUID orden(UUID compra) {
        return consultas.compra(comprador, compra).ordenes().getFirst().ordenId();
    }

    private UUID id(MvcResult respuesta, String campo) throws Exception {
        return UUID.fromString(json.readTree(respuesta.getResponse().getContentAsString()).path(campo).asString());
    }

    private int comprasDe(UUID cliente) {
        return jdbc.queryForObject("SELECT count(*) FROM compras WHERE usuario_id=?", Integer.class, cliente);
    }

    private List<JsonNode> eventos(UUID compra) {
        return jdbc.queryForList("SELECT cuerpo FROM order_outbox WHERE cuerpo LIKE ?", String.class, "%" + compra + "%")
                .stream().map(json::readTree).toList();
    }

    private List<JsonNode> eventosPago(UUID compra) {
        return eventos(compra).stream().filter(e -> e.path("eventType").asString().equals("order.pago.resultado.v1")).toList();
    }

    private static String bearer(UUID usuario, String rol) {
        return "Bearer " + sign(claims().subject(usuario.toString()).claim("role", rol).build(), KEYS, JWSAlgorithm.RS256);
    }
}
