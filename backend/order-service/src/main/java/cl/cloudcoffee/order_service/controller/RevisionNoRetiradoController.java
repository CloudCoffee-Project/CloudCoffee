package cl.cloudcoffee.order_service.controller;

import cl.cloudcoffee.errors.BusinessException;
import cl.cloudcoffee.order_service.creacion.CreacionCompraService;
import cl.cloudcoffee.order_service.dto.RevisarNoRetiradoRequest;
import cl.cloudcoffee.order_service.revision.RevisionNoRetiradoService;
import java.net.URI;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.json.JsonMapper;

@RestController
public class RevisionNoRetiradoController {
    private static final Set<String> ROLES_AUTORIZADOS = Set.of("CAJERO", "ADMIN_CAFETERIA");

    private final RevisionNoRetiradoService revisiones;
    private final JsonMapper json;

    public RevisionNoRetiradoController(RevisionNoRetiradoService revisiones, JsonMapper json) {
        this.revisiones = revisiones;
        this.json = json;
    }

    @PostMapping(path = "/orders/{id}/no-retirado/revisar", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> revisar(
            @AuthenticationPrincipal Jwt jwt,
            @PathVariable UUID id,
            @RequestHeader(name = "Idempotency-Key", required = false) String clave,
            @RequestBody(required = false) String cuerpo) {
        UUID actorId = actor(jwt);
        UUID key = clave(clave);
        RevisarNoRetiradoRequest request = parsear(cuerpo);
        var respuesta = revisiones.revisar(actorId, id, key, request);
        var builder = ResponseEntity.status(respuesta.status())
                .cacheControl(CacheControl.noStore())
                .contentType(respuesta.status() == 200
                        ? MediaType.APPLICATION_JSON
                        : MediaType.APPLICATION_PROBLEM_JSON);
        if (respuesta.replay()) {
            builder.header("Idempotency-Replayed", "true");
        }
        return builder.body(respuesta.cuerpo());
    }

    private RevisarNoRetiradoRequest parsear(String cuerpo) {
        if (cuerpo == null || cuerpo.isBlank()) {
            throw badRequest("SOLICITUD_INVALIDA", "El cuerpo JSON es obligatorio.");
        }
        try {
            return json.readValue(cuerpo, RevisarNoRetiradoRequest.class);
        } catch (RuntimeException invalid) {
            throw badRequest("SOLICITUD_INVALIDA", "El cuerpo JSON de revisión es inválido.");
        }
    }

    private static UUID clave(String clave) {
        try {
            return CreacionCompraService.uuid(clave);
        } catch (BusinessException invalid) {
            throw badRequest("IDEMPOTENCY_KEY_INVALIDA", "Idempotency-Key debe ser un UUID.");
        }
    }

    private static UUID actor(Jwt jwt) {
        String role = jwt.getClaimAsString("role");
        if (role == null || !ROLES_AUTORIZADOS.contains(role)) {
            throw new BusinessException(HttpStatus.FORBIDDEN, URI.create("/problems/rol-no-permitido"),
                    "Rol no permitido", "Solo personal autorizado de cafetería puede revisar órdenes no retiradas.",
                    "ROL_NO_PERMITIDO");
        }
        return CreacionCompraService.uuid(jwt.getSubject());
    }

    private static BusinessException badRequest(String code, String detail) {
        return new BusinessException(HttpStatus.BAD_REQUEST,
                URI.create("/problems/" + code.toLowerCase(Locale.ROOT).replace('_', '-')),
                "Solicitud inválida", detail, code);
    }
}
