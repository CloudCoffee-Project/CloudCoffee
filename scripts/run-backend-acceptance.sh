#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
REPORT_DIR="${ACCEPTANCE_REPORT_DIR:-$PROJECT_ROOT/backend/target/acceptance}"
RUN_MAVEN=true
RUN_COMPOSE=true
EPHEMERAL=false

usage() {
    cat <<'EOF'
Uso: ./scripts/run-backend-acceptance.sh [opciones]

Opciones:
  --maven-only     Ejecuta solo las suites Maven de todos los módulos backend
  --compose-only   Ejecuta solo las verificaciones sobre Docker Compose (smoke + E2E + evidencias)
  --ephemeral      Reinicia volúmenes (docker compose down -v) antes y limpia al finalizar
  --report-dir D   Directorio para logs y evidencias no versionadas (predeterminado: backend/target/acceptance)
  -h, --help       Muestra esta ayuda
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --maven-only)
            RUN_COMPOSE=false
            ;;
        --compose-only)
            RUN_MAVEN=false
            ;;
        --ephemeral)
            EPHEMERAL=true
            ;;
        --report-dir)
            shift
            [ "$#" -gt 0 ] || { echo "Falta argumento para --report-dir" >&2; exit 2; }
            REPORT_DIR="$1"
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

mkdir -p "$REPORT_DIR"
ENV_FILE="${SMOKE_ENV_FILE:-$PROJECT_ROOT/.env}"

cleanup() {
    local exit_code=$?
    if [ "$EPHEMERAL" = true ] && [ "$RUN_COMPOSE" = true ]; then
        echo "==> Limpiando contenedores y volúmenes de la ejecución efímera"
        docker compose --project-directory "$PROJECT_ROOT" --env-file "$ENV_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
    fi
    exit "$exit_code"
}
trap cleanup EXIT

echo "==> [1/4] Validando docker-compose.yml"
docker compose --project-directory "$PROJECT_ROOT" --env-file "$ENV_FILE" config --quiet

if [ "$RUN_MAVEN" = true ]; then
    echo "==> [2/4] Ejecutando suites Maven de todos los módulos backend"
    (
        cd "$PROJECT_ROOT/backend"
        ./auth-service/mvnw --batch-mode --no-transfer-progress test
    ) | tee "$REPORT_DIR/maven-all.log"
fi

if [ "$RUN_COMPOSE" = true ]; then
    echo "==> [3/4] Iniciando/validando entorno Docker Compose y ejecutando flujos E2E"
    if [ "$EPHEMERAL" = true ]; then
        docker compose --project-directory "$PROJECT_ROOT" --env-file "$ENV_FILE" down -v --remove-orphans
    fi

    RATE_LIMIT_LOGIN_CAPACITY=50 "$PROJECT_ROOT/scripts/smoke-compose.sh" | tee "$REPORT_DIR/smoke-compose.log"
    docker compose --project-directory "$PROJECT_ROOT" --env-file "$ENV_FILE" ps > "$REPORT_DIR/compose-ps.txt"

    python3 "$PROJECT_ROOT/scripts/e2e_approved_purchase.py" | tee "$REPORT_DIR/e2e-approved.log"
    python3 "$PROJECT_ROOT/scripts/e2e_failure_compensations.py" | tee "$REPORT_DIR/e2e-failures.log"

    echo "==> [4/4] Recolectando evidencias sanitizadas (RabbitMQ, Mailpit, PDF)"
    docker compose --project-directory "$PROJECT_ROOT" --env-file "$ENV_FILE" exec -T rabbitmq \
        rabbitmqctl list_queues name messages consumers > "$REPORT_DIR/rabbitmq-queues.txt"

    curl -fsS --max-time 10 "http://127.0.0.1:8025/api/v1/messages?limit=10" \
        | python3 -c '
import json, sys
data = json.load(sys.stdin)
msgs = [{"Subject": m.get("Subject"), "To": [t.get("Address") for t in m.get("To", [])]} for m in data.get("messages", [])]
print(json.dumps({"total": data.get("total", 0), "sample": msgs}, indent=2, ensure_ascii=False))
' > "$REPORT_DIR/mailpit-messages.json"

    # Descarga de comprobante PDF de orden pagada seed (8888...8804) vía Gateway sin guardar JWT.
    GATEWAY_URL="http://127.0.0.1:${API_GATEWAY_PORT:-18080}"
    SEED_PW="${E2E_SEED_PASSWORD:-CafeDemo123!}"
    JWT_TOKEN=$(curl -fsS -X POST "$GATEWAY_URL/v1/auth/login" \
        -H "Content-Type: application/json" \
        -d "{\"email\":\"comprador@cloudcoffee.dev\",\"password\":\"$SEED_PW\"}" \
        | python3 -c 'import json, sys; print(json.load(sys.stdin)["accessToken"])')
    curl -fsS --max-time 10 \
        -H "Authorization: Bearer $JWT_TOKEN" \
        "$GATEWAY_URL/v1/orders/88888888-8888-4888-8888-888888888804/boleta" \
        -o "$REPORT_DIR/comprobante-aceptacion.pdf"
    unset JWT_TOKEN SEED_PW
    head -c 5 "$REPORT_DIR/comprobante-aceptacion.pdf" | grep -q '%PDF-'
fi

cat > "$REPORT_DIR/summary.md" <<EOF
# Resumen de Ejecución de Aceptación Backend

- Fecha: $(date -Is)
- SHA evaluado: $(git -C "$PROJECT_ROOT" rev-parse HEAD)
- Rama: $(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD)
- Maven ejecutado: $RUN_MAVEN
- Docker Compose + E2E ejecutado: $RUN_COMPOSE
EOF

echo "==> Aceptación backend completada correctamente. Evidencias en: $REPORT_DIR"
