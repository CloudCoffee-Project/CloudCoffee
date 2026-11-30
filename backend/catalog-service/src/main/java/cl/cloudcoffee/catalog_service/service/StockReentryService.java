package cl.cloudcoffee.catalog_service.service;

import java.net.URI;
import java.time.Clock;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import cl.cloudcoffee.catalog_service.dto.ReenterStockRequest;
import cl.cloudcoffee.catalog_service.dto.StockAdjustmentResponse;
import cl.cloudcoffee.catalog_service.messaging.StockEventPublisher;
import cl.cloudcoffee.catalog_service.model.entity.StockAdjustment;
import cl.cloudcoffee.catalog_service.model.enums.OfferStatus;
import cl.cloudcoffee.catalog_service.model.enums.StockAdjustmentReason;
import cl.cloudcoffee.catalog_service.model.enums.StockReservationStatus;
import cl.cloudcoffee.catalog_service.repository.OfferRepository;
import cl.cloudcoffee.catalog_service.repository.StockAdjustmentRepository;
import cl.cloudcoffee.catalog_service.repository.StockReservationRepository;
import cl.cloudcoffee.errors.BusinessException;

/**
 * Reingreso interno e idempotente de stock por ítems no retirados (INT2-127).
 * Reutiliza {@link StockAdjustment} con motivo {@link StockAdjustmentReason#REINGRESO_NO_RETIRADO}
 * y la restricción única {@code (offer_id, adjusted_by, idempotency_key)}.
 */
@Service
public class StockReentryService {
    private static final int MAX_REENTRY_QUANTITY = 10_000;

    private final OfferRepository offerRepository;
    private final StockReservationRepository reservationRepository;
    private final StockReservationService reservationService;
    private final StockAdjustmentRepository adjustmentRepository;
    private final StockEventPublisher stockEventPublisher;
    private final Clock clock;

    public StockReentryService(
            OfferRepository offerRepository,
            StockReservationRepository reservationRepository,
            StockReservationService reservationService,
            StockAdjustmentRepository adjustmentRepository,
            StockEventPublisher stockEventPublisher,
            Clock clock) {
        this.offerRepository = offerRepository;
        this.reservationRepository = reservationRepository;
        this.reservationService = reservationService;
        this.adjustmentRepository = adjustmentRepository;
        this.stockEventPublisher = stockEventPublisher;
        this.clock = clock;
    }

    @Transactional
    public Result reenter(ReenterStockRequest request) {
        validar(request);

        var offer = offerRepository.findByIdForUpdate(request.offerId())
                .orElseThrow(() -> error(HttpStatus.NOT_FOUND, "Oferta no encontrada",
                        "La oferta indicada no existe.", "OFERTA_NO_ENCONTRADA"));

        var existing = adjustmentRepository.findByOfferIdAndAdjustedByAndIdempotencyKey(
                request.offerId(), request.actorId(), request.idempotencyKey());
        if (existing.isPresent()) {
            var adjustment = existing.get();
            if (adjustment.getReason() != StockAdjustmentReason.REINGRESO_NO_RETIRADO
                    || !adjustment.getQuantity().equals(request.quantity())) {
                throw error(HttpStatus.CONFLICT, "Clave de idempotencia reutilizada",
                        "La clave de reingreso ya fue usada con otra operación o cantidad.",
                        "IDEMPOTENCY_CONFLICT");
            }
            return new Result(StockAdjustmentResponse.from(adjustment), true);
        }

        int stockBeforeOperation = reservationService.expireForAdjustment(request.offerId());
        int previousStock = offer.getStock();
        long availableStock = (long) previousStock + request.quantity();
        long reserved = reservationRepository.sumQuantityByOfferAndStatus(
                request.offerId(), StockReservationStatus.RESERVED);
        if (availableStock + reserved > Integer.MAX_VALUE) {
            throw error(HttpStatus.CONFLICT, "Stock fuera de rango",
                    "El total de unidades disponibles y reservadas excede el máximo admitido.",
                    "STOCK_FUERA_DE_RANGO");
        }

        int stock = (int) availableStock;
        offer.setStock(stock);
        offer.setStatus(OfferStatus.AVAILABLE);
        offerRepository.flush();

        String note = normalizeNote(request.note(), request.orderId());
        StockAdjustment adjustment = new StockAdjustment();
        adjustment.setOffer(offer);
        adjustment.setAdjustedBy(request.actorId());
        adjustment.setIdempotencyKey(request.idempotencyKey());
        adjustment.setQuantity(request.quantity());
        adjustment.setReason(StockAdjustmentReason.REINGRESO_NO_RETIRADO);
        adjustment.setNote(note);
        adjustment.setPreviousStock(previousStock);
        adjustment.setStock(stock);
        adjustment.setAdjustedAt(clock.instant().truncatedTo(ChronoUnit.MICROS));
        adjustmentRepository.saveAndFlush(adjustment);

        stockEventPublisher.publishStockUpdated(offer);
        stockEventPublisher.publishProductAvailableIfRestocked(offer, stockBeforeOperation);
        return new Result(StockAdjustmentResponse.from(adjustment), false);
    }

    private static void validar(ReenterStockRequest request) {
        if (request == null || request.orderId() == null || request.offerId() == null
                || request.actorId() == null || request.idempotencyKey() == null
                || request.quantity() == null || request.quantity() < 1
                || request.quantity() > MAX_REENTRY_QUANTITY) {
            throw error(HttpStatus.BAD_REQUEST, "Solicitud inválida",
                    "orderId, offerId, actorId, idempotencyKey y quantity (1..10000) son obligatorios.",
                    "SOLICITUD_INVALIDA");
        }
        if (request.note() != null && request.note().strip().length() > 200) {
            throw error(HttpStatus.BAD_REQUEST, "Nota inválida",
                    "La nota no puede superar 200 caracteres.", "SOLICITUD_INVALIDA");
        }
    }

    private static String normalizeNote(String note, UUID orderId) {
        if (note != null && !note.isBlank()) {
            return note.strip();
        }
        return "Reingreso orden no retirada " + orderId;
    }

    private static BusinessException error(HttpStatus status, String title, String detail, String code) {
        return new BusinessException(status, URI.create("/problems/" + code.toLowerCase().replace('_', '-')),
                title, detail, code);
    }

    public record Result(StockAdjustmentResponse adjustment, boolean replayed) {
    }
}
