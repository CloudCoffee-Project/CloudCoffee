package cl.cloudcoffee.api_gateway;

import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.client5.http.impl.classic.HttpClients;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.apache.hc.core5.util.TimeValue;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.http.client.HttpComponentsClientHttpRequestFactory;

/**
 * Mitigación temporal para agotamiento del pool HTTP del proxy.
 *
 * <p>Las conexiones SockJS/HttpStream son largas y pueden ocupar el pool. Este
 * parche sube el tamaño del pool; no reemplaza el arreglo de fondo (WS nativo /
 * ruta WS fuera del pool HTTP del gateway MVC).
 */
@Configuration(proxyBeanMethods = false)
public class GatewayHttpClientConfig {

    @Bean
    @Primary
    ClientHttpRequestFactory clientHttpRequestFactory(
            @Value("${cloudcoffee.gateway.http-client.max-conn-total:200}") int maxConnTotal,
            @Value("${cloudcoffee.gateway.http-client.max-conn-per-route:50}") int maxConnPerRoute) {
        var connectionManager = PoolingHttpClientConnectionManagerBuilder.create()
                .setMaxConnTotal(maxConnTotal)
                .setMaxConnPerRoute(maxConnPerRoute)
                .setDefaultConnectionConfig(ConnectionConfig.custom()
                        .setTimeToLive(TimeValue.ofMinutes(5))
                        .build())
                .build();

        CloseableHttpClient httpClient = HttpClients.custom()
                .setConnectionManager(connectionManager)
                .evictExpiredConnections()
                .evictIdleConnections(TimeValue.ofMinutes(1))
                .build();

        return new HttpComponentsClientHttpRequestFactory(httpClient);
    }
}