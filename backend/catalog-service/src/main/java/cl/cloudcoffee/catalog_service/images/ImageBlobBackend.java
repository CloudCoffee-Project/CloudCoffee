package cl.cloudcoffee.catalog_service.images;

import java.util.Optional;

/** Backend de persistencia binaria para imágenes ya validadas y recodificadas a PNG. */
interface ImageBlobBackend {

    void put(String key, byte[] pngBytes);

    Optional<byte[]> get(String key);

    void deleteQuietly(String key);
}
