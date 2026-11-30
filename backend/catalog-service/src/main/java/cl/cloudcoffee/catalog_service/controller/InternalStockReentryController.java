package cl.cloudcoffee.catalog_service.controller;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import cl.cloudcoffee.catalog_service.dto.ReenterStockRequest;
import cl.cloudcoffee.catalog_service.dto.StockAdjustmentResponse;
import cl.cloudcoffee.catalog_service.service.StockReentryService;

@RestController
@RequestMapping("/internal/servicios/catalogo/reingresos")
public class InternalStockReentryController {

    private final StockReentryService reentryService;

    public InternalStockReentryController(StockReentryService reentryService) {
        this.reentryService = reentryService;
    }

    @PostMapping
    public ResponseEntity<StockAdjustmentResponse> reenter(@RequestBody ReenterStockRequest request) {
        var result = reentryService.reenter(request);
        return result.replayed()
                ? ResponseEntity.ok(result.adjustment())
                : ResponseEntity.status(HttpStatus.CREATED).body(result.adjustment());
    }
}
