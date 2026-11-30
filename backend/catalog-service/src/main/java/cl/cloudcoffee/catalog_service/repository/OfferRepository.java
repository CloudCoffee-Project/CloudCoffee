package cl.cloudcoffee.catalog_service.repository;
import cl.cloudcoffee.catalog_service.model.entity.*;
import cl.cloudcoffee.catalog_service.dto.CafeteriaInventoryItemResponse;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.UUID;

import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import java.util.List;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

public interface OfferRepository extends JpaRepository<Offer, UUID> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT o FROM Offer o WHERE o.id = :offerId")
    java.util.Optional<Offer> findByIdForUpdate(@Param("offerId") UUID offerId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT o FROM Offer o WHERE o.id = :offerId AND o.cafeteria.id = :cafeteriaId")
    java.util.Optional<Offer> findForUpdateInCafeteria(
            @Param("offerId") UUID offerId, @Param("cafeteriaId") UUID cafeteriaId);

    @Modifying
    @Query(value = """
        UPDATE offer
        SET stock = stock - :quantity,
            version = version + 1,
            status = CASE WHEN stock - :quantity = 0 THEN 'OUT_OF_STOCK' ELSE status END
        WHERE id = :offerId
          AND status = 'AVAILABLE'
          AND stock >= :quantity
          AND administrative_active = true
          AND EXISTS (
              SELECT 1
              FROM product p
              JOIN cafeteria c ON c.id = offer.cafeteria_id
              WHERE p.id = offer.product_id
                AND p.status = 'ACTIVE'
                AND EXISTS (SELECT 1 FROM category cat WHERE cat.id = p.category_id AND cat.active = true)
                AND c.status = 'OPEN'
                AND c.active = true
          )
        """, nativeQuery = true)
    int reserveStock(@Param("offerId") UUID offerId, @Param("quantity") int quantity);

    @Query("""
        SELECT o FROM Offer o
        JOIN FETCH o.cafeteria c
        WHERE o.product.id = :productId
          AND o.product.status = cl.cloudcoffee.catalog_service.model.enums.ProductStatus.ACTIVE
          AND o.product.category.active = true
          AND c.campus.id = :campusId
          AND c.campus.active = true
          AND c.active = true
          AND c.status = cl.cloudcoffee.catalog_service.model.enums.CafeteriaStatus.OPEN
          AND o.administrativeActive = true
        ORDER BY o.price ASC
    """)
    List<Offer> findOffersByProductAndCampus(
            @Param("productId") UUID productId,
            @Param("campusId") UUID campusId
    );

    // INT2-65: inventario completo de una cafetería, sin filtrar por estado.
    @Query(value = """
        SELECT new cl.cloudcoffee.catalog_service.dto.CafeteriaInventoryItemResponse(
            o.id, p.id, p.name, o.price, o.stock, o.status, o.administrativeActive, o.bajaAt, o.version,
            COALESCE((SELECT SUM(r.quantity) FROM StockReservation r WHERE r.offer = o
                AND r.status = cl.cloudcoffee.catalog_service.model.enums.StockReservationStatus.RESERVED), 0L))
        FROM Offer o JOIN o.product p
        WHERE o.cafeteria.id = :cafeteriaId
          AND (:administrativa IS NULL OR o.administrativeActive = :administrativa)
          AND LOCATE(LOWER(:busqueda), LOWER(p.name)) > 0
        ORDER BY p.name ASC, o.id ASC
    """, countQuery = """
        SELECT COUNT(o) FROM Offer o
        WHERE o.cafeteria.id = :cafeteriaId
          AND (:administrativa IS NULL OR o.administrativeActive = :administrativa)
          AND LOCATE(LOWER(:busqueda), LOWER(o.product.name)) > 0
    """)
    Page<CafeteriaInventoryItemResponse> findInventoryByCafeteria(@Param("cafeteriaId") UUID cafeteriaId,
            @Param("administrativa") Boolean administrativa, @Param("busqueda") String busqueda, Pageable pageable);

    // INT2-116: un seguimiento puntual exige que la cafetería ofrezca el producto, en cualquier estado.
    @Query("""
        SELECT COUNT(o) > 0 FROM Offer o
        WHERE o.cafeteria.id = :cafeteriaId AND o.product.id = :productId
    """)
    boolean existsOffer(@Param("cafeteriaId") UUID cafeteriaId, @Param("productId") UUID productId);
}
