package cl.cloudcoffee.catalog_service.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import com.nimbusds.jose.JWSAlgorithm;

import cl.cloudcoffee.catalog_service.messaging.StockEventPublisher;
import cl.cloudcoffee.catalog_service.model.entity.Cafeteria;
import cl.cloudcoffee.catalog_service.model.entity.Campus;
import cl.cloudcoffee.catalog_service.model.entity.Category;
import cl.cloudcoffee.catalog_service.model.entity.Offer;
import cl.cloudcoffee.catalog_service.model.entity.Product;
import cl.cloudcoffee.catalog_service.model.enums.CafeteriaStatus;
import cl.cloudcoffee.catalog_service.model.enums.OfferStatus;
import cl.cloudcoffee.catalog_service.model.enums.ProductStatus;
import cl.cloudcoffee.catalog_service.repository.CafeteriaRepository;
import cl.cloudcoffee.catalog_service.repository.CampusRepository;
import cl.cloudcoffee.catalog_service.repository.CategoryRepository;
import cl.cloudcoffee.catalog_service.repository.OfferRepository;
import cl.cloudcoffee.catalog_service.repository.ProductRepository;
import cl.cloudcoffee.security.InternalServiceAuthenticationFilter;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(properties = {
        "spring.datasource.url=${RESERVATION_TEST_DB_URL:jdbc:h2:mem:stock-reentries;DB_CLOSE_DELAY=-1;MODE=PostgreSQL;LOCK_TIMEOUT=10000}",
        "spring.datasource.username=${RESERVATION_TEST_DB_USER:sa}",
        "spring.datasource.password=${RESERVATION_TEST_DB_PASSWORD:}",
        "catalog.reservations.expiration-scan-ms=3600000",
        "management.tracing.enabled=false"
})
@AutoConfigureMockMvc
class StockReentryIntegrationTests extends JwtTestSupport {

    private static final Instant NOW = Instant.parse("2026-11-23T16:00:00Z");

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired JsonMapper json;
    @Autowired CampusRepository campusRepository;
    @Autowired CafeteriaRepository cafeteriaRepository;
    @Autowired CategoryRepository categoryRepository;
    @Autowired ProductRepository productRepository;
    @Autowired OfferRepository offerRepository;
    @MockitoBean Clock clock;
    @Value("${cloudcoffee.internal.token}") String internalToken;

    private Offer offer;

    @BeforeEach
    void setup() {
        when(clock.instant()).thenReturn(NOW);
        jdbc.update("DELETE FROM catalog_outbox");
        jdbc.update("DELETE FROM stock_adjustment");
        jdbc.update("DELETE FROM stock_reservation");

        Campus campus = new Campus();
        campus.setName("Campus " + UUID.randomUUID());
        campus = campusRepository.saveAndFlush(campus);

        Cafeteria cafeteria = new Cafeteria();
        cafeteria.setCampus(campus);
        cafeteria.setName("Cafeteria Central");
        cafeteria.setStatus(CafeteriaStatus.OPEN);
        cafeteria = cafeteriaRepository.saveAndFlush(cafeteria);

        Category category = new Category();
        category.setName("Cafe " + UUID.randomUUID());
        category = categoryRepository.saveAndFlush(category);

        Product product = new Product();
        product.setCategory(category);
        product.setName("Latte " + UUID.randomUUID());
        product.setStatus(ProductStatus.ACTIVE);
        product = productRepository.saveAndFlush(product);

        offer = new Offer();
        offer.setCafeteria(cafeteria);
        offer.setProduct(product);
        offer.setPrice(BigDecimal.valueOf(2500));
        offer.setStock(0);
        offer.setStatus(OfferStatus.OUT_OF_STOCK);
        offer = offerRepository.saveAndFlush(offer);
    }

    @Test
    void reenterStockIsIdempotentAndPublishesOutboxOnce() throws Exception {
        UUID orderId = UUID.randomUUID();
        UUID actorId = UUID.randomUUID();
        UUID key = UUID.randomUUID();
        String body = json.writeValueAsString(Map.of(
                "orderId", orderId,
                "offerId", offer.getId(),
                "actorId", actorId,
                "idempotencyKey", key,
                "quantity", 3,
                "note", "Reingreso test"));

        mvc.perform(post("/internal/servicios/catalogo/reingresos")
                        .header(InternalServiceAuthenticationFilter.HEADER, internalToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.motivo").value("REINGRESO_NO_RETIRADO"))
                .andExpect(jsonPath("$.cantidad").value(3))
                .andExpect(jsonPath("$.stockAnterior").value(0))
                .andExpect(jsonPath("$.stockActual").value(3));

        // Repetir con la misma clave devuelve 200 sin incrementar stock ni duplicar outbox.
        mvc.perform(post("/internal/servicios/catalogo/reingresos")
                        .header(InternalServiceAuthenticationFilter.HEADER, internalToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.stockActual").value(3));

        Offer reloaded = offerRepository.findById(offer.getId()).orElseThrow();
        assertThat(reloaded.getStock()).isEqualTo(3);
        assertThat(reloaded.getStatus()).isEqualTo(OfferStatus.AVAILABLE);

        Integer outboxCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM catalog_outbox WHERE event_type = ?",
                Integer.class, StockEventPublisher.STOCK_UPDATED_EVENT);
        assertThat(outboxCount).isEqualTo(1);
    }

    @Test
    void reenterRejectsIdempotencyConflictAndRequiresInternalToken() throws Exception {
        UUID orderId = UUID.randomUUID();
        UUID actorId = UUID.randomUUID();
        UUID key = UUID.randomUUID();
        String firstBody = json.writeValueAsString(Map.of(
                "orderId", orderId,
                "offerId", offer.getId(),
                "actorId", actorId,
                "idempotencyKey", key,
                "quantity", 2));
        String conflictingBody = json.writeValueAsString(Map.of(
                "orderId", orderId,
                "offerId", offer.getId(),
                "actorId", actorId,
                "idempotencyKey", key,
                "quantity", 5));

        mvc.perform(post("/internal/servicios/catalogo/reingresos")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(firstBody))
                .andExpect(status().isUnauthorized());

        String userJwt = token();
        mvc.perform(post("/internal/servicios/catalogo/reingresos")
                        .header("Authorization", "Bearer " + userJwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(firstBody))
                .andExpect(status().isForbidden());

        mvc.perform(post("/internal/servicios/catalogo/reingresos")
                        .header(InternalServiceAuthenticationFilter.HEADER, internalToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(firstBody))
                .andExpect(status().isCreated());

        mvc.perform(post("/internal/servicios/catalogo/reingresos")
                        .header(InternalServiceAuthenticationFilter.HEADER, internalToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(conflictingBody))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));

        assertThat(offerRepository.findById(offer.getId()).orElseThrow().getStock()).isEqualTo(2);
    }

    @Test
    void concurrentReentriesWithSameKeyIncrementStockExactlyOnce() throws Exception {
        UUID orderId = UUID.randomUUID();
        UUID actorId = UUID.randomUUID();
        UUID key = UUID.randomUUID();
        String body = json.writeValueAsString(Map.of(
                "orderId", orderId,
                "offerId", offer.getId(),
                "actorId", actorId,
                "idempotencyKey", key,
                "quantity", 4));

        int threads = 4;
        var executor = Executors.newFixedThreadPool(threads);
        try {
            List<Callable<Integer>> tasks = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                tasks.add(() -> mvc.perform(post("/internal/servicios/catalogo/reingresos")
                                .header(InternalServiceAuthenticationFilter.HEADER, internalToken)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(body))
                        .andReturn().getResponse().getStatus());
            }
            var futures = executor.invokeAll(tasks);
            List<Integer> statuses = new ArrayList<>();
            for (var f : futures) {
                statuses.add(f.get());
            }
            assertThat(statuses).allMatch(s -> s == 200 || s == 201);
        } finally {
            executor.shutdownNow();
        }

        assertThat(offerRepository.findById(offer.getId()).orElseThrow().getStock()).isEqualTo(4);
        Integer outboxCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM catalog_outbox WHERE event_type = ?",
                Integer.class, StockEventPublisher.STOCK_UPDATED_EVENT);
        assertThat(outboxCount).isEqualTo(1);
    }
}
