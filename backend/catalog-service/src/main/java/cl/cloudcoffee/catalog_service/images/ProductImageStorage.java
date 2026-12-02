package cl.cloudcoffee.catalog_service.images;

import cl.cloudcoffee.errors.BusinessException;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import javax.imageio.ImageIO;
import javax.imageio.stream.ImageInputStream;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

/** Archivos de imagen inmutables, independientes del nombre recibido del navegador. */
@Component
public class ProductImageStorage {

    private final ImageBlobBackend backend;

    public ProductImageStorage(String directory) {
        this.backend = new FilesystemImageBlobBackend(directory);
    }

    ProductImageStorage(ImageBlobBackend backend) {
        this.backend = backend;
    }

    @Autowired
    public ProductImageStorage(
            @Value("${catalog.images.storage-type:filesystem}") String storageType,
            @Value("${catalog.images.directory:./data/product-images}") String directory,
            @Value("${catalog.images.s3.endpoint:}") String s3Endpoint,
            @Value("${catalog.images.s3.bucket:}") String s3Bucket,
            @Value("${catalog.images.s3.region:us-east-1}") String s3Region,
            @Value("${catalog.images.s3.access-key:}") String s3AccessKey,
            @Value("${catalog.images.s3.secret-key:}") String s3SecretKey,
            @Value("${catalog.images.s3.prefix:}") String s3Prefix,
            @Value("${catalog.images.s3.path-style:true}") boolean s3PathStyle) {
        String normalizedType = storageType == null ? "filesystem" : storageType.trim().toLowerCase(Locale.ROOT);
        this.backend = switch (normalizedType) {
            case "filesystem", "local" -> new FilesystemImageBlobBackend(directory);
            case "s3", "minio" -> new S3ImageBlobBackend(
                    s3Endpoint, s3Bucket, s3Region, s3AccessKey, s3SecretKey, s3Prefix, s3PathStyle);
            default -> throw new IllegalStateException("Tipo de storage de imágenes no soportado: " + storageType);
        };
    }

    public record Stored(String key) {}

    public Stored store(MultipartFile file) {
        if (file.isEmpty() || file.getSize() > 5 * 1024 * 1024) throw invalid("La imagen debe tener entre 1 byte y 5 MB.");
        if (!Set.of("image/jpeg", "image/png").contains(Objects.toString(file.getContentType(), ""))) throw invalid("Solo se admite JPEG o PNG.");
        BufferedImage image = decode(file);
        try {
            // Recodificar elimina metadata/contenido ajeno a la imagen y fija el MIME servido.
            var output = new ByteArrayOutputStream();
            ImageIO.write(image, "png", output);
            byte[] bytes = output.toByteArray();
            if (bytes.length > 8 * 1024 * 1024) throw invalid("La imagen procesada es demasiado grande.");
            String key = UUID.randomUUID() + ".png";
            backend.put(key, bytes);
            return new Stored(key);
        } catch (IOException error) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "No se pudo guardar la imagen.", error);
        }
    }

    private static BufferedImage decode(MultipartFile file) {
        try (var source = file.getInputStream(); ImageInputStream input = ImageIO.createImageInputStream(source)) {
            if (input == null) throw invalid("La imagen no es válida.");
            var readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) throw invalid("No se pudo reconocer la imagen.");
            var reader = readers.next();
            try {
                reader.setInput(input, true, true);
                String format = reader.getFormatName().toLowerCase(Locale.ROOT);
                if (!(format.equals("png") || format.equals("jpeg")) || !file.getContentType().equals("image/" + format)) throw invalid("El contenido no coincide con el formato declarado.");
                int width = reader.getWidth(0), height = reader.getHeight(0);
                if (width < 1 || height < 1 || width > 4096 || height > 4096 || (long) width * height > 4_000_000) throw invalid("La imagen admite hasta 4 millones de píxeles y 4096 px por lado.");
                BufferedImage image = reader.read(0);
                if (image == null) throw invalid("La imagen no es válida.");
                return image;
            } finally { reader.dispose(); }
        } catch (IOException error) { throw invalid("La imagen está dañada o incompleta."); }
    }

    public byte[] read(String key) {
        if (!key.matches("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.png")) throw missing();
        return backend.get(key).orElseThrow(ProductImageStorage::missing);
    }

    public void discard(String key) {
        backend.deleteQuietly(key);
    }

    private static BusinessException missing() { return new BusinessException(HttpStatus.NOT_FOUND, URI.create("/problems/image-not-found"), "Imagen no encontrada", "La imagen solicitada no existe.", "IMAGE_NOT_FOUND"); }
    static BusinessException invalid(String detail) { return new BusinessException(HttpStatus.BAD_REQUEST, URI.create("/problems/image-invalid"), "Imagen inválida", detail, "IMAGE_INVALID"); }
}
