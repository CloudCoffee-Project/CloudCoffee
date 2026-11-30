package cl.cloudcoffee.notification_service.email;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "notification_email_delivery")
public class NotificationEmailDelivery {

    @Id
    private UUID id;

    @Column(name = "event_id", nullable = false)
    private UUID eventId;

    @Column(name = "channel", nullable = false, length = 20)
    private String channel;

    @Column(name = "event_type", nullable = false, length = 120)
    private String eventType;

    @Column(name = "notification_type", nullable = false, length = 30)
    private String notificationType;

    @Column(name = "recipient_user_id", nullable = false)
    private UUID recipientUserId;

    @Column(name = "purchase_id", nullable = false)
    private UUID purchaseId;

    @Column(name = "order_id")
    private UUID orderId;

    @Column(name = "amount")
    private Long amount;

    @Column(name = "currency", length = 3)
    private String currency;

    @Column(name = "payment_state", length = 30)
    private String paymentState;

    @Column(name = "status", nullable = false, length = 20)
    private String status;

    @Column(name = "attempt_count", nullable = false)
    private int attemptCount;

    @Column(name = "next_attempt_at", nullable = false)
    private Instant nextAttemptAt;

    @Column(name = "last_error", length = 100)
    private String lastError;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected NotificationEmailDelivery() {
    }

    public NotificationEmailDelivery(
            UUID id,
            UUID eventId,
            String eventType,
            String notificationType,
            UUID recipientUserId,
            UUID purchaseId,
            UUID orderId,
            Long amount,
            String currency,
            String paymentState,
            Instant now
    ) {
        this.id = id;
        this.eventId = eventId;
        this.channel = "EMAIL";
        this.eventType = eventType;
        this.notificationType = notificationType;
        this.recipientUserId = recipientUserId;
        this.purchaseId = purchaseId;
        this.orderId = orderId;
        this.amount = amount;
        this.currency = currency;
        this.paymentState = paymentState;
        this.status = "PENDING";
        this.attemptCount = 0;
        this.nextAttemptAt = now;
        this.createdAt = now;
        this.updatedAt = now;
    }

    public boolean isDue(Instant now) {
        return "PENDING".equals(status) && !nextAttemptAt.isAfter(now);
    }

    public void beginAttempt(Instant now) {
        attemptCount++;
        updatedAt = now;
    }

    public void markSent(Instant now) {
        status = "SENT";
        lastError = null;
        updatedAt = now;
    }

    public void scheduleRetry(Instant retryAt, String errorCode) {
        nextAttemptAt = retryAt;
        lastError = errorCode;
        updatedAt = Instant.now();
    }

    public void markDead(String errorCode, Instant now) {
        status = "DEAD";
        lastError = errorCode;
        updatedAt = now;
    }

    public UUID getId() { return id; }
    public UUID getEventId() { return eventId; }
    public String getEventType() { return eventType; }
    public String getNotificationType() { return notificationType; }
    public UUID getRecipientUserId() { return recipientUserId; }
    public UUID getPurchaseId() { return purchaseId; }
    public UUID getOrderId() { return orderId; }
    public Long getAmount() { return amount; }
    public String getCurrency() { return currency; }
    public String getPaymentState() { return paymentState; }
    public String getStatus() { return status; }
    public int getAttemptCount() { return attemptCount; }
    public String getLastError() { return lastError; }
}
