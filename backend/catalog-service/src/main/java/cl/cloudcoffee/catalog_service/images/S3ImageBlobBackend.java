package cl.cloudcoffee.catalog_service.images;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.Optional;
import java.util.TreeMap;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * Cliente S3/MinIO compatible con AWS Signature Version 4 (PUT/GET/DELETE) sobre HttpClient.
 * Soporta path-style (MinIO, R2, Spaces) y virtual-hosted-style.
 */
final class S3ImageBlobBackend implements ImageBlobBackend {

    private static final DateTimeFormatter AMZ_DATE = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);
    private static final DateTimeFormatter DATE_STAMP = DateTimeFormatter.ofPattern("yyyyMMdd").withZone(ZoneOffset.UTC);
    private static final String EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

    private final URI endpoint;
    private final String bucket;
    private final String region;
    private final String accessKey;
    private final String secretKey;
    private final String prefix;
    private final boolean pathStyle;
    private final HttpClient http;
    private final Clock clock;

    S3ImageBlobBackend(
            String endpoint,
            String bucket,
            String region,
            String accessKey,
            String secretKey,
            String prefix,
            boolean pathStyle) {
        this(endpoint, bucket, region, accessKey, secretKey, prefix, pathStyle,
                HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build(), Clock.systemUTC());
    }

    S3ImageBlobBackend(
            String endpoint,
            String bucket,
            String region,
            String accessKey,
            String secretKey,
            String prefix,
            boolean pathStyle,
            HttpClient http,
            Clock clock) {
        this.endpoint = URI.create(requireNonBlank(endpoint, "catalog.images.s3.endpoint").replaceAll("/+$", ""));
        this.bucket = requireNonBlank(bucket, "catalog.images.s3.bucket");
        this.region = (region == null || region.isBlank()) ? "us-east-1" : region.trim();
        this.accessKey = requireNonBlank(accessKey, "catalog.images.s3.access-key");
        this.secretKey = requireNonBlank(secretKey, "catalog.images.s3.secret-key");
        String cleanPrefix = prefix == null ? "" : prefix.replaceAll("^/+", "").replaceAll("/+$", "");
        this.prefix = cleanPrefix.isEmpty() ? "" : cleanPrefix + "/";
        this.pathStyle = pathStyle;
        this.http = http;
        this.clock = clock;
    }

    @Override
    public void put(String key, byte[] pngBytes) {
        HttpRequest req = signedRequest("PUT", key, pngBytes, "image/png", "public, max-age=31536000, immutable");
        try {
            HttpResponse<byte[]> resp = http.send(req, HttpResponse.BodyHandlers.ofByteArray());
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                        "No se pudo guardar la imagen en S3 (HTTP " + resp.statusCode() + ").");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Carga en S3 interrumpida.", e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "No se pudo conectar con S3.", e);
        }
    }

    @Override
    public Optional<byte[]> get(String key) {
        HttpRequest req = signedRequest("GET", key, new byte[0], null, null);
        try {
            HttpResponse<byte[]> resp = http.send(req, HttpResponse.BodyHandlers.ofByteArray());
            if (resp.statusCode() == 404) {
                return Optional.empty();
            }
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                        "No se pudo leer la imagen desde S3 (HTTP " + resp.statusCode() + ").");
            }
            return Optional.of(resp.body());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Lectura en S3 interrumpida.", e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "No se pudo conectar con S3.", e);
        }
    }

    @Override
    public void deleteQuietly(String key) {
        try {
            HttpRequest req = signedRequest("DELETE", key, new byte[0], null, null);
            http.send(req, HttpResponse.BodyHandlers.discarding());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (IOException ignored) {
            // Limpieza best-effort de huérfanos.
        }
    }

    private HttpRequest signedRequest(String method, String key, byte[] payload, String contentType, String cacheControl) {
        String objectKey = prefix + key;
        String basePath = endpoint.getPath() == null ? "" : endpoint.getPath().replaceAll("/+$", "");
        String targetHost = pathStyle ? hostHeader(endpoint) : bucket + "." + hostHeader(endpoint);
        String canonicalUri = pathStyle
                ? basePath + "/" + bucket + "/" + objectKey
                : basePath + "/" + objectKey;
        if (!canonicalUri.startsWith("/")) {
            canonicalUri = "/" + canonicalUri;
        }

        URI targetUri = URI.create(endpoint.getScheme() + "://" + targetHost + canonicalUri);
        var now = clock.instant();
        String amzDate = AMZ_DATE.format(now);
        String dateStamp = DATE_STAMP.format(now);
        String payloadHash = payload.length == 0 ? EMPTY_SHA256 : sha256Hex(payload);

        TreeMap<String, String> signedHeaders = new TreeMap<>();
        signedHeaders.put("host", targetHost);
        signedHeaders.put("x-amz-content-sha256", payloadHash);
        signedHeaders.put("x-amz-date", amzDate);
        if (contentType != null) {
            signedHeaders.put("content-type", contentType);
        }

        StringBuilder canonicalHeaders = new StringBuilder();
        StringBuilder headerList = new StringBuilder();
        for (var entry : signedHeaders.entrySet()) {
            canonicalHeaders.append(entry.getKey()).append(':').append(entry.getValue()).append('\n');
            if (!headerList.isEmpty()) headerList.append(';');
            headerList.append(entry.getKey());
        }

        String canonicalRequest = method + "\n"
                + canonicalUri + "\n"
                + "\n"
                + canonicalHeaders + "\n"
                + headerList + "\n"
                + payloadHash;

        String scope = dateStamp + "/" + region + "/s3/aws4_request";
        String stringToSign = "AWS4-HMAC-SHA256\n"
                + amzDate + "\n"
                + scope + "\n"
                + sha256Hex(canonicalRequest.getBytes(StandardCharsets.UTF_8));

        byte[] signingKey = hmacSha256(
                hmacSha256(
                        hmacSha256(
                                hmacSha256(("AWS4" + secretKey).getBytes(StandardCharsets.UTF_8), dateStamp),
                                region),
                        "s3"),
                "aws4_request");
        String signature = HexFormat.of().formatHex(hmacSha256(signingKey, stringToSign));
        String authorization = "AWS4-HMAC-SHA256 Credential=" + accessKey + "/" + scope
                + ", SignedHeaders=" + headerList + ", Signature=" + signature;

        HttpRequest.Builder builder = HttpRequest.newBuilder(targetUri)
                .timeout(Duration.ofSeconds(15))
                .header("Authorization", authorization)
                .header("x-amz-date", amzDate)
                .header("x-amz-content-sha256", payloadHash);
        if (contentType != null) {
            builder.header("Content-Type", contentType);
        }
        if (cacheControl != null) {
            builder.header("Cache-Control", cacheControl);
        }

        return switch (method) {
            case "PUT" -> builder.PUT(HttpRequest.BodyPublishers.ofByteArray(payload)).build();
            case "DELETE" -> builder.DELETE().build();
            default -> builder.GET().build();
        };
    }

    private static String hostHeader(URI uri) {
        int port = uri.getPort();
        if (port == -1 || (uri.getScheme().equals("http") && port == 80) || (uri.getScheme().equals("https") && port == 443)) {
            return uri.getHost();
        }
        return uri.getHost() + ":" + port;
    }

    private static String requireNonBlank(String value, String property) {
        if (value == null || value.isBlank()) {
            throw new IllegalStateException("Falta configurar la propiedad obligatoria " + property);
        }
        return value.trim();
    }

    private static String sha256Hex(byte[] data) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("SHA-256 no disponible", e);
        }
    }

    private static byte[] hmacSha256(byte[] key, String data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 no disponible", e);
        }
    }
}
