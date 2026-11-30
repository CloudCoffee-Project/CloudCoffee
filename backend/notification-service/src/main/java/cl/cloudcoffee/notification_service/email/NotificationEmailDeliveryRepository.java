package cl.cloudcoffee.notification_service.email;

import jakarta.persistence.LockModeType;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface NotificationEmailDeliveryRepository
        extends JpaRepository<NotificationEmailDelivery, UUID> {

    boolean existsByEventIdAndChannel(UUID eventId, String channel);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            select delivery from NotificationEmailDelivery delivery
            where delivery.status = 'PENDING' and delivery.nextAttemptAt <= :now
            order by delivery.createdAt
            """)
    List<NotificationEmailDelivery> lockDueDeliveries(@Param("now") Instant now, Pageable pageable);

    List<NotificationEmailDelivery> findAllByStatusOrderByCreatedAt(String status, Pageable pageable);
}
