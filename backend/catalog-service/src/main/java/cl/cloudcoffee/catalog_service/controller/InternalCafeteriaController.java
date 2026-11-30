package cl.cloudcoffee.catalog_service.controller;

import java.util.UUID;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import cl.cloudcoffee.catalog_service.dto.CafeteriaResponse;
import cl.cloudcoffee.catalog_service.service.CafeteriaAdministrationService;

/**
 * Consulta interna de una cafetería para otros servicios (Auth la usa al invitar y reasignar personal).
 *
 * <p>Va fuera del prefijo {@code /catalog}: solo bajo {@code /internal/servicios/**} la autentica el token
 * entre servicios y un JWT de usuario recibe 403. INT2-59 detectó que estas rutas estaban publicadas como
 * {@code /catalog/internal/...}: Auth recibía 404 ("no existe") y cualquier JWT podía leerlas.
 */
@RestController
@RequestMapping("/internal/servicios")
public class InternalCafeteriaController {
    private final CafeteriaAdministrationService service;

    public InternalCafeteriaController(CafeteriaAdministrationService service) {
        this.service = service;
    }

    @GetMapping("/catalogo/cafeterias/{cafeteriaId}")
    public CafeteriaResponse detalleInternoCatalogoCafeteria(@PathVariable UUID cafeteriaId) {
        return service.detalleCafeteria(cafeteriaId);
    }

    @GetMapping("/cafeterias/{cafeteriaId}")
    public CafeteriaResponse detalleInternoCafeteria(@PathVariable UUID cafeteriaId) {
        return service.detalleCafeteria(cafeteriaId);
    }
}
