// Proxy local de desarrollo para usar el API remoto desde Expo web.
//
// El API remoto solo permite el origen https://cloudcoffee.inf.uct.cl, así que
// las peticiones desde http://localhost:8081 fallan con "Invalid CORS request".
// Este proceso reenvía HTTP y WebSocket al API remoto, quita el Origin hacia
// arriba y responde el preflight CORS localmente. No requiere Docker.
//
// Uso:
//   node scripts/api-proxy.js
//   PORT=19000 TARGET_HOST=api-cloudcoffee.inf.uct.cl node scripts/api-proxy.js

const http = require('http');
const https = require('https');
const tls = require('tls');

const PORT = Number(process.env.PORT || 19000);
const TARGET_HOST = process.env.TARGET_HOST || 'api-cloudcoffee.inf.uct.cl';
const TARGET_PORT = Number(process.env.TARGET_PORT || 443);

function aplicarCors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    req.headers['access-control-request-headers'] ||
      'Accept, Authorization, Content-Type, Idempotency-Key'
  );
  res.setHeader('Access-Control-Max-Age', '600');
}

function headersHaciaArriba(req) {
  const headers = { ...req.headers, host: TARGET_HOST };
  // El API remoto rechaza cualquier Origin que no sea su web oficial. El
  // navegador ya fue validado por este proxy; hacia arriba no hace falta.
  delete headers.origin;
  delete headers.referer;
  return headers;
}

function headersDeRespuesta(headers) {
  const limpios = { ...headers };
  delete limpios['access-control-allow-origin'];
  delete limpios['access-control-allow-credentials'];
  delete limpios['access-control-allow-methods'];
  delete limpios['access-control-allow-headers'];
  delete limpios['access-control-max-age'];
  return limpios;
}

function responderError(res, status, mensaje) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: mensaje }));
}

const server = http.createServer((req, res) => {
  aplicarCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const upstream = https.request(
    {
      host: TARGET_HOST,
      port: TARGET_PORT,
      method: req.method,
      path: req.url,
      headers: headersHaciaArriba(req),
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, headersDeRespuesta(upstreamRes.headers));
      upstreamRes.pipe(res);
    }
  );

  upstream.setTimeout(30000, () => {
    upstream.destroy(new Error('El API remoto no respondió a tiempo.'));
  });

  upstream.on('error', (error) => {
    responderError(res, 502, `No se pudo contactar el API remoto: ${error.message}`);
  });

  req.pipe(upstream);
});

// SockJS arranca con WebSocket y cae a XHR si no está disponible. El upgrade
// se reenvía a nivel TLS para conservar el handshake y los frames STOMP.
server.on('upgrade', (req, clientSocket, head) => {
  const upstreamSocket = tls.connect(
    { host: TARGET_HOST, port: TARGET_PORT, servername: TARGET_HOST },
    () => {
      const headers = headersHaciaArriba(req);
      const lineas = [`GET ${req.url} HTTP/1.1`];
      for (const [nombre, valor] of Object.entries(headers)) {
        for (const item of Array.isArray(valor) ? valor : [valor]) {
          lineas.push(`${nombre}: ${item}`);
        }
      }
      upstreamSocket.write(`${lineas.join('\r\n')}\r\n\r\n`);
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    }
  );

  upstreamSocket.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => upstreamSocket.destroy());
});

server.listen(PORT, '127.0.0.1', () => {
  console.warn(`[api-proxy] http://localhost:${PORT} -> https://${TARGET_HOST}`);
});
