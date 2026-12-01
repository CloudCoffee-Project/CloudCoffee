package cl.cloudcoffee.notification_service.email;

import java.util.Optional;
import java.util.UUID;

public interface EmailRecipientDirectory {

    Optional<String> verifiedClientEmail(UUID userId);
}
