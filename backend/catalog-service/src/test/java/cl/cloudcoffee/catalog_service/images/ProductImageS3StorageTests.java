package cl.cloudcoffee.catalog_service.images;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cl.cloudcoffee.catalog_service.repository.CampusRepository;
import cl.cloudcoffee.catalog_service.repository.ProductRepository;
import cl.cloudcoffee.errors.BusinessException;
import cl.cloudcoffee.security.testing.JwtTestSupport;
import com.jayway.jsonpath.JsonPath;
import com.nimbusds.jose.JWSAlgorithm;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "management.tracing.enabled=false",
        "spring.datasource.url=jdbc:h2:mem:product-images-s3;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password="
})
@AutoConfigureMockMvc
@ActiveProfiles("dev")
class ProductImageS3StorageTests extends JwtTestSupport {

    private static final String PRODUCT = "33333333-3333-4333-8333-333333333333";
    private static final String CAMPUS = "11111111-1111-4111-8111-111111111111";
    private static final Map<String, byte[]> BUCKET_OBJECTS = new ConcurrentHashMap<>();
    private static final Map<String, String> LAST_AUTH = new ConcurrentHashMap<>();
    private static final HttpServer S3_SERVER = startMockS3();

    @LocalServerPort int port;
    @Autowired MockMvc mvc;
    @Autowired ProductRepository products;
    @Autowired CampusRepository campuses;

    @DynamicPropertySource
    static void registerS3(DynamicPropertyRegistry registry) {
        registry.add("catalog.images.storage-type", () -> "s3");
        registry.add("catalog.images.s3.endpoint", () -> "http://127.0.0.1:" + S3_SERVER.getAddress().getPort());
        registry.add("catalog.images.s3.bucket", () -> "cloudcoffee-images");
        registry.add("catalog.images.s3.region", () -> "us-east-1");
        registry.add("catalog.images.s3.access-key", () -> "minio-test-key");
        registry.add("catalog.images.s3.secret-key", () -> "minio-test-secret");
        registry.add("catalog.images.s3.prefix", () -> "catalog/");
        registry.add("catalog.images.s3.path-style", () -> "true");
    }

    @AfterAll
    static void stopServer() {
        S3_SERVER.stop(0);
    }

    @Test
    void editingProductWithPhotoUpdatesDataAndStoresPhotoInS3() throws Exception {
        var product = products.findById(UUID.fromString(PRODUCT)).orElseThrow();
        long version = product.getVersion();
        String updatedName = product.getName() + " editado";
        String boundary = "product-edit-test";
        var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/catalog/admin/productos/" + PRODUCT))
                .header(HttpHeaders.AUTHORIZATION, bearer("SUPER_ADMIN"))
                .header(HttpHeaders.CONTENT_TYPE, "multipart/form-data; boundary=" + boundary)
                .method("PATCH", HttpRequest.BodyPublishers.concat(
                        HttpRequest.BodyPublishers.ofString("--" + boundary + "\r\n"
                                + "Content-Disposition: form-data; name=\"producto\"\r\n"
                                + "Content-Type: application/json\r\n\r\n"),
                        HttpRequest.BodyPublishers.ofByteArray(productEdit(updatedName, version).getBytes()),
                        HttpRequest.BodyPublishers.ofString("\r\n--" + boundary + "\r\n"
                                + "Content-Disposition: form-data; name=\"imagen\"; filename=\"foto.png\"\r\n"
                                + "Content-Type: image/png\r\n\r\n"),
                        HttpRequest.BodyPublishers.ofByteArray(png("foto.png").getBytes()),
                        HttpRequest.BodyPublishers.ofString("\r\n--" + boundary + "--\r\n")))
                .build();
        var response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).withFailMessage(response.body()).isEqualTo(200);

        var updated = products.findById(UUID.fromString(PRODUCT)).orElseThrow();
        String url = updated.getImageUrl();
        assertThat(JsonPath.parse(response.body()).read("$.imagenUrl", String.class)).isEqualTo(url);
        assertThat(updated.getName()).isEqualTo(updatedName);
        assertThat(updated.getVersion()).isEqualTo(version + 1);

        String key = url.substring(url.lastIndexOf('/') + 1);
        byte[] storedBytes = BUCKET_OBJECTS.get("/cloudcoffee-images/catalog/" + key);
        assertThat(storedBytes).isNotEmpty();
        mvc.perform(get(url.substring(3))).andExpect(status().isOk()).andExpect(content().bytes(storedBytes));
    }

    @Test
    void rejectedProductEditKeepsPriorDataAndLeavesNoExtraObject() throws Exception {
        var product = products.findById(UUID.fromString(PRODUCT)).orElseThrow();
        Set<String> objectsBefore = Set.copyOf(BUCKET_OBJECTS.keySet());

        mvc.perform(multipart(HttpMethod.PATCH, "/catalog/admin/productos/{id}", PRODUCT)
                        .file(productEdit("Nombre con versión obsoleta", product.getVersion() + 1))
                        .file(png("foto.png"))
                        .header("Authorization", bearer("SUPER_ADMIN")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VERSION_CONFLICTO"));

        var storedProduct = products.findById(UUID.fromString(PRODUCT)).orElseThrow();
        assertThat(storedProduct.getName()).isEqualTo(product.getName());
        assertThat(storedProduct.getImageUrl()).isEqualTo(product.getImageUrl());
        assertThat(BUCKET_OBJECTS.keySet()).isEqualTo(objectsBefore);
    }

    @Test
    void uploadAndPublicReadPersistInS3WithSigV4() throws Exception {
        String json = mvc.perform(multipart("/catalog/productos/{id}/imagen", PRODUCT)
                        .file(png("foto.png"))
                        .header("Authorization", bearer("SUPER_ADMIN")))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();

        String url = products.findById(UUID.fromString(PRODUCT)).orElseThrow().getImageUrl();
        assertThat(json).contains(url);
        assertThat(url).matches("/v1/catalog/imagenes/[a-f0-9-]{36}\\.png");

        String key = url.substring(url.lastIndexOf('/') + 1);
        String expectedPath = "/cloudcoffee-images/catalog/" + key;
        assertThat(BUCKET_OBJECTS).containsKey(expectedPath);
        assertThat(LAST_AUTH.get("PUT")).startsWith("AWS4-HMAC-SHA256 Credential=minio-test-key/");

        byte[] storedBytes = BUCKET_OBJECTS.get(expectedPath);
        assertThat(ImageIO.read(new ByteArrayInputStream(storedBytes)).getWidth()).isEqualTo(8);

        mvc.perform(get(url.substring(3)))
                .andExpect(status().isOk())
                .andExpect(content().contentType("image/png"))
                .andExpect(content().bytes(storedBytes))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"));
        assertThat(LAST_AUTH.get("GET")).startsWith("AWS4-HMAC-SHA256 Credential=minio-test-key/");
    }

    @Test
    void campusUploadStoresImageInS3AndExposesItThroughCatalog() throws Exception {
        var result = mvc.perform(multipart("/catalog/admin/campus/{id}/imagen", CAMPUS)
                        .file(png("campus.png"))
                        .header("Authorization", bearer("SUPER_ADMIN")))
                .andExpect(status().isOk());

        String url = campuses.findById(UUID.fromString(CAMPUS)).orElseThrow().getImageUrl();
        assertThat(url).matches("/v1/catalog/imagenes/[a-f0-9-]{36}\\.png");
        result.andExpect(jsonPath("$.imagenUrl").value(url));

        byte[] storedBytes = BUCKET_OBJECTS.get("/cloudcoffee-images/catalog/" + url.substring(url.lastIndexOf('/') + 1));
        assertThat(storedBytes).isNotEmpty();
        assertThat(ImageIO.read(new ByteArrayInputStream(storedBytes)).getWidth()).isEqualTo(8);

        mvc.perform(get(url.substring(3)))
                .andExpect(status().isOk())
                .andExpect(content().contentType("image/png"))
                .andExpect(content().bytes(storedBytes));
    }

    @Test
    void missingObjectInS3Returns404AndDiscardDeletesObject() throws Exception {
        String missingUrl = "/catalog/imagenes/" + UUID.randomUUID() + ".png";
        mvc.perform(get(missingUrl)).andExpect(status().isNotFound());

        var storage = new ProductImageStorage(
                "s3", "./data/unused",
                "http://127.0.0.1:" + S3_SERVER.getAddress().getPort(),
                "cloudcoffee-images", "us-east-1", "minio-test-key", "minio-test-secret",
                "catalog/", true);
        var stored = storage.store(png("temp.png"));
        String objectPath = "/cloudcoffee-images/catalog/" + stored.key();
        assertThat(BUCKET_OBJECTS).containsKey(objectPath);

        storage.discard(stored.key());
        assertThat(BUCKET_OBJECTS).doesNotContainKey(objectPath);
        assertThat(LAST_AUTH.get("DELETE")).startsWith("AWS4-HMAC-SHA256 Credential=minio-test-key/");
        assertThatThrownBy(() -> storage.read(stored.key())).isInstanceOf(BusinessException.class);
    }

    @Test
    void rejectsMissingRequiredS3Configuration() {
        assertThatThrownBy(() -> new ProductImageStorage(
                "s3", "./data/unused", "", "bucket", "us-east-1", "key", "secret", "", true))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("catalog.images.s3.endpoint");
    }

    private static HttpServer startMockS3() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", ProductImageS3StorageTests::handleS3);
            server.start();
            return server;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private static void handleS3(HttpExchange exchange) throws IOException {
        String method = exchange.getRequestMethod();
        String path = exchange.getRequestURI().getPath();
        String auth = exchange.getRequestHeaders().getFirst("Authorization");
        if (auth == null || !auth.startsWith("AWS4-HMAC-SHA256 ")) {
            exchange.sendResponseHeaders(403, -1);
            exchange.close();
            return;
        }
        LAST_AUTH.put(method, auth);

        switch (method) {
            case "PUT" -> {
                byte[] body = exchange.getRequestBody().readAllBytes();
                BUCKET_OBJECTS.put(path, body);
                exchange.sendResponseHeaders(200, -1);
            }
            case "GET" -> {
                byte[] body = BUCKET_OBJECTS.get(path);
                if (body == null) {
                    exchange.sendResponseHeaders(404, -1);
                } else {
                    exchange.getResponseHeaders().add("Content-Type", "image/png");
                    exchange.sendResponseHeaders(200, body.length);
                    exchange.getResponseBody().write(body);
                }
            }
            case "DELETE" -> {
                BUCKET_OBJECTS.remove(path);
                exchange.sendResponseHeaders(204, -1);
            }
            default -> exchange.sendResponseHeaders(405, -1);
        }
        exchange.close();
    }

    private MockMultipartFile productEdit(String name, long version) {
        String json = """
                {"nombre":"%s","version":%d}
                """.formatted(name, version);
        return new MockMultipartFile("producto", "producto.json", "application/json",
                json.getBytes(StandardCharsets.UTF_8));
    }

    private MockMultipartFile png(String name) throws IOException {
        var image = new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB);
        var out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return new MockMultipartFile("imagen", name, "image/png", out.toByteArray());
    }

    private String bearer(String role) {
        return "Bearer " + sign(
                claims().subject(UUID.randomUUID().toString()).claim("role", role).build(),
                KEYS, JWSAlgorithm.RS256);
    }
}
