#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
OUTPUT_DIR="${DEMO_EVIDENCE_DIR:-$PROJECT_ROOT/backend/target/demo-evidence}"
API_URL="${DEMO_API_URL:-https://api-cloudcoffee.inf.uct.cl}"
WEB_URL="${DEMO_WEB_URL:-https://cloudcoffee.inf.uct.cl}"
PUBLIC_ONLY=false

usage() {
    cat <<'EOF'
Uso: ./scripts/collect-demo-evidence.sh [opciones]

Recolecta únicamente evidencia no sensible para INT2-70. No inicia pagos, no
crea usuarios, no modifica stock y no almacena JWT, cookies ni tokens QR.

Opciones:
  --public          Omite el estado del Docker Compose local
  --api-url URL     URL pública del API Gateway
  --web-url URL     URL pública de la aplicación web
  --output-dir DIR  Directorio de salida (por defecto backend/target/demo-evidence)
  -h, --help        Muestra esta ayuda
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --public)
            PUBLIC_ONLY=true
            ;;
        --api-url)
            shift
            [ "$#" -gt 0 ] || { echo "Falta URL para --api-url" >&2; exit 2; }
            API_URL="${1%/}"
            ;;
        --web-url)
            shift
            [ "$#" -gt 0 ] || { echo "Falta URL para --web-url" >&2; exit 2; }
            WEB_URL="${1%/}"
            ;;
        --output-dir)
            shift
            [ "$#" -gt 0 ] || { echo "Falta directorio para --output-dir" >&2; exit 2; }
            OUTPUT_DIR="$1"
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            usage >&2
            exit 2
            ;;
    esac
    shift
done

for command in curl git; do
    command -v "$command" >/dev/null 2>&1 || {
        echo "Falta la herramienta requerida: $command" >&2
        exit 2
    }
done

mkdir -p "$OUTPUT_DIR"
RUN_AT="$(date -Is)"
SHA="$(git -C "$PROJECT_ROOT" rev-parse HEAD)"
BRANCH="$(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD)"

echo "==> Consultando salud pública del Gateway"
curl --fail --silent --show-error --max-time 15 \
    "$API_URL/actuator/health" > "$OUTPUT_DIR/gateway-health.json"

echo "==> Consultando cabeceras públicas de la web"
curl --fail --silent --show-error --head --max-time 15 \
    "$WEB_URL" > "$OUTPUT_DIR/web-headers.txt"

if [ "$PUBLIC_ONLY" = false ]; then
    command -v docker >/dev/null 2>&1 || {
        echo "Docker no está disponible; usa --public para omitir Compose" >&2
        exit 2
    }
    echo "==> Registrando estado local de Docker Compose"
    docker compose --project-directory "$PROJECT_ROOT" config --quiet
    docker compose --project-directory "$PROJECT_ROOT" ps \
        > "$OUTPUT_DIR/compose-ps.txt"
fi

cat > "$OUTPUT_DIR/metadata.md" <<EOF
# Evidencia técnica de demo INT2-70

- Recolectada: $RUN_AT
- SHA: \`$SHA\`
- Rama: \`$BRANCH\`
- API Gateway: \`$API_URL\`
- Web: \`$WEB_URL\`
- Alcance: comprobaciones públicas no mutantes$([ "$PUBLIC_ONLY" = false ] && printf ' y estado Compose local')

Archivos:

- \`gateway-health.json\`
- \`web-headers.txt\`
$([ "$PUBLIC_ONLY" = false ] && printf '%s\n' '- `compose-ps.txt`')

Este directorio no contiene contraseñas, JWT, cookies, tokens QR, credenciales
de Mercado Pago ni payloads de usuarios. Los artefactos se generan bajo
\`backend/target/\` y no se versionan.
EOF

echo "==> Evidencia sanitizada disponible en: $OUTPUT_DIR"
