package cl.cloudcoffee.order_service.revision;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** Plan durable serializado en {@code revisiones_no_retirados.plan}. */
public class PlanNoRetirado {
    public String codigoOrden;
    public List<Linea> lineas = new ArrayList<>();

    public static class Linea {
        public UUID ordenItemId;
        public UUID ofertaId;
        public UUID productoId;
        public String decision;
        public int cantidad;
        public UUID reingresoKey;
        public boolean reingresado;
    }
}
