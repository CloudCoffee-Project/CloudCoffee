package cl.cloudcoffee.order_service.service;

import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** Recupera después de reinicios y vence en lotes las órdenes cuyo plazo de retiro terminó. */
@Component
@ConditionalOnProperty(name = "cloudcoffee.retiro.expiration-enabled", havingValue = "true", matchIfMissing = true)
public class RecuperacionRetiros {
    private static final Logger LOG = LoggerFactory.getLogger(RecuperacionRetiros.class);
    private final VencimientoRetiroService vencimientos;
    private final int lote;

    public RecuperacionRetiros(VencimientoRetiroService vencimientos,
            @Value("${cloudcoffee.retiro.expiration-batch-size:100}") int lote) {
        if (lote < 1 || lote > 1000) {
            throw new IllegalArgumentException("ORDER_PICKUP_EXPIRATION_BATCH_SIZE debe estar entre 1 y 1000");
        }
        this.vencimientos = vencimientos;
        this.lote = lote;
    }

    @Scheduled(fixedDelayString = "${cloudcoffee.retiro.expiration-scan-ms:30000}",
            initialDelayString = "${cloudcoffee.retiro.expiration-scan-ms:30000}")
    public void recuperar() {
        for (UUID ordenId : vencimientos.buscarPendientes(lote)) {
            try {
                vencimientos.vencer(ordenId);
            } catch (PessimisticLockingFailureException | QueryTimeoutException ocupada) {
                // Otra instancia o la entrega posee la compra. El próximo barrido volverá a evaluarla.
            } catch (RuntimeException error) {
                LOG.error("No se pudo vencer el retiro de la orden {}", ordenId, error);
            }
        }
    }
}
