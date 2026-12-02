package cl.cloudcoffee.catalog_service.images;

import java.io.IOException;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** Almacenamiento local en disco con escritura atómica mediante archivo temporal. */
final class FilesystemImageBlobBackend implements ImageBlobBackend {

    private final Path directory;

    FilesystemImageBlobBackend(String directory) {
        this.directory = Path.of(directory).toAbsolutePath().normalize();
    }

    @Override
    public void put(String key, byte[] pngBytes) {
        try {
            Files.createDirectories(directory);
            Path temporary = Files.createTempFile(directory, "upload-", ".tmp");
            try {
                Files.write(temporary, pngBytes);
                try {
                    Files.move(temporary, directory.resolve(key), StandardCopyOption.ATOMIC_MOVE);
                } catch (AtomicMoveNotSupportedException unsupported) {
                    Files.move(temporary, directory.resolve(key));
                }
            } finally {
                Files.deleteIfExists(temporary);
            }
        } catch (IOException error) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "No se pudo guardar la imagen.", error);
        }
    }

    @Override
    public Optional<byte[]> get(String key) {
        try {
            return Optional.of(Files.readAllBytes(directory.resolve(key)));
        } catch (NoSuchFileException absent) {
            return Optional.empty();
        } catch (IOException error) {
            throw new IllegalStateException("No se pudo leer la imagen", error);
        }
    }

    @Override
    public void deleteQuietly(String key) {
        try {
            Files.deleteIfExists(directory.resolve(key));
        } catch (IOException error) {
            // Un huérfano se conserva; nunca se elimina una imagen ajena.
        }
    }
}
