CREATE TABLE notification_email_delivery (
    id UUID PRIMARY KEY,
    event_id UUID NOT NULL,
    channel VARCHAR(20) NOT NULL,
    event_type VARCHAR(120) NOT NULL,
    notification_type VARCHAR(30) NOT NULL,
    recipient_user_id UUID NOT NULL,
    purchase_id UUID NOT NULL,
    order_id UUID,
    amount BIGINT,
    currency VARCHAR(3),
    payment_state VARCHAR(30),
    status VARCHAR(20) NOT NULL,
    attempt_count INTEGER NOT NULL,
    next_attempt_at TIMESTAMP WITH TIME ZONE NOT NULL,
    last_error VARCHAR(100),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uq_notification_email_delivery_event_channel UNIQUE (event_id, channel),
    CONSTRAINT ck_notification_email_delivery_channel CHECK (channel = 'EMAIL'),
    CONSTRAINT ck_notification_email_delivery_type CHECK (
        notification_type IN ('PURCHASE_CREATED', 'PURCHASE_PAID', 'PURCHASE_REJECTED',
                              'ORDER_READY', 'ORDER_DELIVERED')
    ),
    CONSTRAINT ck_notification_email_delivery_status CHECK (status IN ('PENDING', 'SENT', 'DEAD')),
    CONSTRAINT ck_notification_email_delivery_attempt_count CHECK (attempt_count >= 0)
);

CREATE INDEX ix_notification_email_delivery_pending
    ON notification_email_delivery (status, next_attempt_at, created_at);
