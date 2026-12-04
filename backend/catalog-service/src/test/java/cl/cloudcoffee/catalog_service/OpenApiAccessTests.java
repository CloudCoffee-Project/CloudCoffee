package cl.cloudcoffee.catalog_service;

import cl.cloudcoffee.security.testing.JwtTestSupport;
import tools.jackson.databind.json.JsonMapper;
import static org.assertj.core.api.Assertions.assertThat;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {"OPENAPI_ENABLED=true", "spring.rabbitmq.listener.simple.auto-startup=false",
        "management.health.rabbit.enabled=false", "management.tracing.enabled=false"})
@AutoConfigureMockMvc
class OpenApiAccessTests extends JwtTestSupport {
    @Autowired MockMvc mvc;
    @Autowired JsonMapper mapper;

    @Test
    void contractDescribesCatalogFiltersPaginationAndActualJwtRules() throws Exception {
        var api = mapper.readTree(mvc.perform(get("/v3/api-docs")).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString());
        assertThat(api.path("paths").size()).isEqualTo(35);
        var activeOfferProducts = api.path("paths")
                .path("/catalog/cafeterias/{cafeteriaId}/productos-activos")
                .path("get");
        assertThat(activeOfferProducts.at("/security/0/bearerAuth").isArray()).isTrue();
        assertThat(activeOfferProducts.at("/responses/200/content/application~1json/schema").isMissingNode())
                .isFalse();
        assertThat(activeOfferProducts.at("/responses/403").isMissingNode()).isFalse();
        var adjustment = api.path("paths").path("/catalog/cafeterias/{cafeteriaId}/ofertas/{ofertaId}/ajustes-stock")
                .path("post");
        assertThat(adjustment.at("/security/0/bearerAuth").isArray()).isTrue();
        assertThat(adjustment.at("/responses/201/headers/Idempotency-Replayed").isMissingNode()).isFalse();
        assertThat(adjustment.at("/responses/409/content/application~1problem+json/schema/$ref").asText())
                .endsWith("/Problem");
        assertThat(api.path("paths").path("/catalog/admin/cafeterias").isObject()).isTrue();
        assertThat(api.path("paths").path("/catalog/admin/categorias").isObject()).isTrue();
        assertThat(api.path("paths").path("/catalog/admin/productos").isObject()).isTrue();
        assertThat(api.at("/paths/~1catalog~1admin~1productos/get/security/0/bearerAuth").isArray()).isTrue();
        var productEdit = api.path("paths").path("/catalog/admin/productos/{productoId}").path("patch");
        assertThat(productEdit.path("operationId").asText()).isEqualTo("editarProducto");
        assertThat(productEdit.at("/requestBody/content/application~1json").isObject()).isTrue();
        assertThat(productEdit.at("/requestBody/content/multipart~1form-data/schema/properties/imagen/format")
                .asText()).isEqualTo("binary");
        assertThat(api.at("/paths/~1catalog~1admin~1productos/post/parameters").toString())
                .contains("Idempotency-Key");
        assertThat(api.at("/components/schemas/CrearProductoRequest/properties/imagenUrl/format").asText())
                .isEqualTo("uri");
        assertThat(api.at("/components/schemas/CrearProductoRequest/properties/imagenUrl/pattern").asText())
                .isEqualTo("^https://");
        assertThat(api.path("paths").path("/catalog/cafeterias/{cafeteriaId}").isObject()).isTrue();
        assertThat(api.path("paths").path("/catalog/cafeterias/{cafeteriaId}/estado-operativo").isObject()).isTrue();
        assertThat(api.at("/paths/~1catalog~1imagenes~1{key}/get/security").isMissingNode()).isTrue();
        assertThat(api.at("/paths/~1catalog~1imagenes~1{key}/get/responses/200/content/image~1png").isMissingNode()).isFalse();
        assertThat(api.at("/paths/~1catalog~1productos~1{id}~1imagen/post/security/0/bearerAuth").isArray()).isTrue();
        assertThat(api.at("/paths/~1catalog~1admin~1imagenes~1productos/get/security/0/bearerAuth").isArray()).isTrue();
        var campusImageUpload = api.path("paths").path("/catalog/admin/campus/{id}/imagen").path("post");
        assertThat(campusImageUpload.at("/security/0/bearerAuth").isArray()).isTrue();
        assertThat(campusImageUpload.at("/requestBody/content/multipart~1form-data/schema/properties/imagen/format")
                .asText()).isEqualTo("binary");
        assertThat(campusImageUpload.at("/responses/409/content/application~1problem+json/schema/$ref")
                .asText()).endsWith("/Problem");
        for (String method : new String[]{"get", "post"}) {
            assertThat(api.at("/paths/~1catalog~1seguimientos/" + method + "/security/0/bearerAuth").isArray()).isTrue();
            assertThat(api.at("/paths/~1catalog~1seguimientos/" + method + "/responses/403/content/application~1problem+json/schema/$ref")
                    .asText()).endsWith("/Problem");
        }
        assertThat(api.at("/paths/~1catalog~1seguimientos/get/responses/200/content/application~1json/schema/type").asText())
                .isEqualTo("array");
        assertThat(api.at("/paths/~1catalog~1seguimientos/get/responses/200/headers/X-Total-Count").isMissingNode()).isFalse();
        assertThat(api.at("/paths/~1catalog~1seguimientos/post/responses/201").isMissingNode()).isFalse();
        assertThat(api.at("/paths/~1catalog~1seguimientos/post/responses/409").isMissingNode()).isFalse();
        assertThat(api.at("/paths/~1catalog~1seguimientos~1{seguimientoId}/delete/responses/204").isMissingNode()).isFalse();
        assertThat(api.at("/paths/~1catalog~1seguimientos~1{seguimientoId}/delete/responses/404").isMissingNode()).isFalse();
        assertThat(api.at("/components/schemas/SeguimientoResponse/properties/cafeteriaId/format").asText()).isEqualTo("uuid");
        assertThat(api.at("/paths/~1catalog~1cafeterias~1{cafeteriaId}~1ofertas/get/security/0/bearerAuth").isArray()).isTrue();
        assertThat(api.at("/servers/0/url").asText()).isEqualTo("/v1");
        assertThat(api.at("/paths/~1catalog~1campus/get/security").isMissingNode()).isTrue();
        assertThat(api.at("/paths/~1catalog~1categorias/get/security").isMissingNode()).isTrue();
        for (String path : new String[]{"/catalog/productos", "/catalog/productos/{id}/ofertas"}) {
            assertThat(api.path("paths").path(path).at("/get/security").isMissingNode()).isTrue();
            assertThat(api.path("paths").path(path).at("/get/responses/400/content/application~1problem+json/schema/$ref").asText())
                    .endsWith("/Problem");
        }
        assertThat(api.at("/paths/~1catalog~1productos~1{id}/get/security").isMissingNode()).isTrue();
        assertThat(api.at("/paths/~1catalog~1productos~1{id}/get/responses/404/content/application~1problem+json/schema/$ref")
                .asText()).endsWith("/Problem");
        var parameters = api.at("/paths/~1catalog~1productos/get/parameters");
        assertThat(parameters).hasSize(6);
        for (var parameter : parameters) {
            if (parameter.path("name").asText().equals("campusId")) {
                assertThat(parameter.path("required").asBoolean()).isTrue();
                assertThat(parameter.at("/schema/format").asText()).isEqualTo("uuid");
            }
            assertThat(parameter.path("description").asText()).isNotBlank();
        }
        assertThat(api.at("/paths/~1catalog~1productos~1{id}~1ofertas/get/responses/200/content/application~1json/schema/type").asText())
                .isEqualTo("array");
        assertThat(api.at("/components/schemas/ProductOfferResponse/properties/price/example").asDouble()).isEqualTo(1500.0);
        assertThat(api.at("/components/schemas/ProductOfferResponse/properties/disponible/type").asText()).isEqualTo("boolean");
        assertThat(api.at("/components/schemas/Problem/properties/timestamp/format").asText()).isEqualTo("date-time");
    }

    @Test
    void documentedPageRetainsExistingSerializationAndFilters() throws Exception {
        var api = mapper.readTree(mvc.perform(get("/v3/api-docs")).andReturn().getResponse().getContentAsString());
        var page = mapper.readTree(mvc.perform(get("/catalog/productos")
                        .header("Authorization", "Bearer " + token())
                        .param("campusId", "11111111-1111-4111-8111-111111111111")
                        .param("page", "0").param("size", "5").param("q", "café").param("sort", "name,asc"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(page.path("content")).isEmpty();
        assertThat(page.path("size").asInt()).isEqualTo(5);
        assertThat(page.path("number").asInt()).isZero();
        assertThat(page.path("totalElements").asInt()).isZero();
        assertThat(page.has("pageable")).isTrue();
        String ref = api.at("/paths/~1catalog~1productos/get/responses/200/content/application~1json/schema/$ref").asText();
        var properties = api.at(ref.substring(1)).path("properties");
        page.properties().forEach(entry -> assertThat(properties.has(entry.getKey())).as(entry.getKey()).isTrue());
        mvc.perform(get("/catalog/productos").header("Authorization", "Bearer " + token()))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.timestamp").isNotEmpty());
    }

    @Test
    void enabledContractIsReadableWithoutJwtAndDoesNotExposeInternalRoutes() throws Exception {
        mvc.perform(get("/v3/api-docs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.openapi").isNotEmpty())
                .andExpect(jsonPath("$.paths['/internal/test/events/user-registered']").doesNotExist())
                .andExpect(jsonPath("$.paths['/actuator/health']").doesNotExist());
    }

    @Test
    void invalidJwtAndWritesRemainProtectedWhilePublicReadRoutesAllowAnonymousRequests() throws Exception {
        mvc.perform(get("/catalog/productos")
                        .param("campusId", "11111111-1111-4111-8111-111111111111")
                        .header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/catalog/productos/33333333-3333-4333-8333-333333333333/ofertas")
                        .param("campusId", "11111111-1111-4111-8111-111111111111")
                        .header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/catalog/productos"))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/catalog/productos"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/v3/api-docs").header("Authorization", "Bearer malformed"))
                .andExpect(status().isUnauthorized());
    }
}
