package cl.cloudcoffee.order_service.dto;

import java.time.Instant;

/** INT2-79: resultado de validar un código sin registrar la entrega. No contiene el código. */
public record ValidacionRetiroResponse(OrdenResponse orden, Instant expiraAt) {}
