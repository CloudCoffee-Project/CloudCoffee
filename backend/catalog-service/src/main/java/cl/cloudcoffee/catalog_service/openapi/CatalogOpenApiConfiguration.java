package cl.cloudcoffee.catalog_service.openapi;

import java.util.List;
import java.util.Map;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.media.ArraySchema;
import io.swagger.v3.oas.models.media.Content;
import io.swagger.v3.oas.models.media.IntegerSchema;
import io.swagger.v3.oas.models.media.ObjectSchema;
import io.swagger.v3.oas.models.media.StringSchema;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.security.SecurityScheme;
import io.swagger.v3.oas.models.servers.Server;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "cloudcoffee.openapi.enabled", havingValue = "true")
public class CatalogOpenApiConfiguration {

    @Bean
    OpenAPI catalogOpenApi() {
        return new OpenAPI()
                .info(new Info().title("CloudCoffee · Catálogo").version("v1")
                        .description("API Sprint 1. Ejemplos ficticios. Consultar y ejecutar a través del API Gateway."))
                .servers(List.of(new Server().url("/v1").description("API Gateway del mismo origen")))
                .components(new Components()
                        .addSecuritySchemes("bearerAuth", new SecurityScheme().type(SecurityScheme.Type.HTTP)
                                .scheme("bearer").bearerFormat("JWT")
                                .description("JWT RS256 obtenido mediante login; pegar solo el accessToken en Authorize.")));
    }

    @Bean
    OpenApiCustomizer catalogErrors() {
        return api -> {
            api.getComponents().addSchemas("Problem", problemSchema());
            api.getPaths().forEach((path, item) -> item.readOperationsMap().forEach((method, operation) -> {
                // Mantener el schema inferido de List/Page y precisar el formato que devuelve MVC.
                // No todas las operaciones tienen 200 (p. ej. 201 o 204 en seguimientos).
                operation.getResponses().values().forEach(response -> {
                    var successContent = response.getContent();
                    if (successContent != null && successContent.containsKey("*/*")) {
                        successContent.addMediaType("application/json", successContent.remove("*/*"));
                    }
                });
                if (path.endsWith("/ajustes-stock") && "POST".equals(method.name())) {
                    stockAdjustmentErrors(operation, path);
                    return;
                }
                if (path.startsWith("/catalog/admin/categorias") || path.startsWith("/catalog/admin/productos")) {
                    catalogAdministrationErrors(operation, method.name(), path);
                    return;
                }
                if (path.startsWith("/catalog/seguimientos")) {
                    seguimientoErrors(operation, method.name(), path);
                    return;
                }
                if (path.startsWith("/catalog/imagenes/") || path.startsWith("/catalog/admin/imagenes/") || path.endsWith("/imagen")) {
                    operation.getResponses().addApiResponse("404", problem("Recurso o imagen inexistente", 404, path));
                    if (!path.startsWith("/catalog/imagenes/")) {
                        operation.getResponses().addApiResponse("400", problem("Página, UUID o imagen inválida (IMAGE_INVALID)", 400, path));
                        operation.getResponses().addApiResponse("401", problem("JWT ausente, inválido o vencido", 401, path));
                        operation.getResponses().addApiResponse("403", problem("Solo SUPER_ADMIN puede gestionar imágenes", 403, path));
                    }
                    if (path.endsWith("/imagen")) {
                        if (path.startsWith("/catalog/admin/campus/")) {
                            operation.getResponses().addApiResponse("409", problem("El campus cambió durante la carga", 409, path));
                        }
                        operation.getResponses().addApiResponse("413", problem("Archivo o solicitud multipart demasiado grande", 413, path));
                        operation.getResponses().addApiResponse("503", problem("Almacenamiento temporalmente no disponible", 503, path));
                    }
                    return;
                }
                if (path.startsWith("/catalog/productos")) {
                    operation.getResponses().addApiResponse("400", problem("Falta campusId o un UUID/parámetro tiene formato inválido", 400, path));
                    if ("/catalog/productos/{id}".equals(path)) {
                        operation.getResponses().remove("400");
                        operation.getResponses().addApiResponse("400", problem(
                                "El UUID del producto no tiene un formato válido.", 400, path));
                    }
                }
                operation.getResponses().addApiResponse("401", problem(
                        path.startsWith("/catalog/productos") ? "JWT ausente o inválido" : "Bearer inválido si se envía; sin Bearer la consulta es pública", 401, path));
                if ("/catalog/productos/{id}".equals(path)) {
                    operation.getResponses().addApiResponse("404", problem(
                            "No existe un producto activo con el identificador indicado.", 404, path));
                }
                if (path.startsWith("/catalog/productos")) {
                    operation.getResponses().addApiResponse("401", problem(
                            "JWT inválido (si se envía); sin JWT la consulta es pública", 401, path));
                }
                operation.getResponses().addApiResponse("500", problem("Error interno; no expone detalles sensibles", 500, path));
            }));
        };
    }

    private static void stockAdjustmentErrors(io.swagger.v3.oas.models.Operation operation, String path) {
        var responses = operation.getResponses();
        responses.addApiResponse("400", problem("JSON, parámetros o clave de idempotencia inválidos", 400, path));
        responses.addApiResponse("401", problem("JWT ausente, inválido o vencido", 401, path));
        responses.addApiResponse("403", problem("Rol o asignación de cafetería no autorizados", 403, path));
        responses.addApiResponse("404", problem("Oferta inexistente o de otra cafetería", 404, path));
        responses.addApiResponse("409", problem(
                "Stock negativo, total fuera de rango o clave de idempotencia reutilizada con otros datos", 409, path));
        responses.addApiResponse("415", problem("Se requiere application/json", 415, path));
        responses.addApiResponse("500", problem("Error interno; no expone detalles sensibles", 500, path));
    }

    private static void catalogAdministrationErrors(io.swagger.v3.oas.models.Operation operation, String method,
            String path) {
        var responses = operation.getResponses();
        responses.addApiResponse("400", problem("Validación, parámetros o clave de idempotencia inválidos", 400, path));
        responses.addApiResponse("401", problem("JWT ausente, inválido o vencido", 401, path));
        responses.addApiResponse("403", problem("Se requiere el rol SUPER_ADMIN", 403, path));
        if (!path.equals("/catalog/admin/categorias") && !path.equals("/catalog/admin/productos")) {
            responses.addApiResponse("404", problem("Categoría o producto no encontrado", 404, path));
        }
        if ("POST".equals(method) || "PATCH".equals(method)) {
            responses.addApiResponse("409", problem(
                    "Nombre duplicado, recurso en uso, versión desactualizada o clave de idempotencia conflictiva",
                    409, path));
            responses.addApiResponse("415", problem("Se requiere application/json", 415, path));
        }
    }

    // INT2-116: rutas que siempre exigen un JWT de CLIENTE.
    private static void seguimientoErrors(io.swagger.v3.oas.models.Operation operation, String method, String path) {
        var responses = operation.getResponses();
        responses.addApiResponse("400", problem("Paginación, JSON, productoId o UUID inválido", 400, path));
        responses.addApiResponse("401", problem("JWT ausente, inválido o vencido", 401, path));
        responses.addApiResponse("403", problem("Rol distinto de CLIENTE (ROL_NO_PERMITIDO)", 403, path));
        if ("POST".equals(method)) {
            responses.addApiResponse("404", problem(
                    "Producto inexistente o cafetería que no ofrece el producto (PRODUCTO_NO_ENCONTRADO, OFERTA_NO_ENCONTRADA)",
                    404, path));
            responses.addApiResponse("409", problem("El producto no está activo (PRODUCTO_INACTIVO)", 409, path));
        }
        if ("DELETE".equals(method)) {
            responses.addApiResponse("404", problem(
                    "Seguimiento inexistente o de otro usuario (SEGUIMIENTO_NO_ENCONTRADO)", 404, path));
        }
        responses.addApiResponse("500", problem("Error interno; no expone detalles sensibles", 500, path));
    }

    private static ObjectSchema problemSchema() {
        var error = new ObjectSchema().addProperty("field", new StringSchema().example("email"))
                .addProperty("message", new StringSchema().example("El correo debe ser válido."));
        var schema = new ObjectSchema();
        schema.addProperty("type", new StringSchema().format("uri-reference").example("about:blank"));
        schema.addProperty("title", new StringSchema().example("Bad Request"));
        schema.addProperty("status", new IntegerSchema().format("int32").example(400));
        schema.addProperty("detail", new StringSchema().example("La solicitud contiene datos inválidos."));
        schema.addProperty("instance", new StringSchema().format("uri-reference").example("/catalog/productos")
                .description("Ruta del proceso que produjo el error; los errores reenviados por Catalog usan su ruta interna."));
        schema.addProperty("timestamp", new StringSchema().format("date-time").example("2026-09-30T12:00:00Z"));
        schema.addProperty("errors", new ArraySchema().items(error).description("Solo presente en errores de validación de campos"));
        schema.setRequired(List.of("type", "title", "status", "detail", "instance", "timestamp"));
        schema.setDescription("Contrato RFC 9457; no incluye contraseñas, tokens ni valores rechazados.");
        return schema;
    }

    private static ApiResponse problem(String description, int status, String path) {
        return new ApiResponse().description(description).content(new Content().addMediaType("application/problem+json",
                new io.swagger.v3.oas.models.media.MediaType().schema(new ObjectSchema().$ref("#/components/schemas/Problem"))
                        .example(Map.of("type", "about:blank", "title", "Error HTTP", "status", status,
                                "detail", description, "instance", path,
                                "timestamp", "2026-09-30T12:00:00Z"))));
    }
}
