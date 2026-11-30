#!/usr/bin/env python3
"""Prueba integrada E2E del flujo aprobado con retiro (INT2-82).

Usa los servicios reales levantados por Docker Compose a través de API Gateway
(auth-service, catalog-service, order-service, RabbitMQ y PostgreSQL por servicio)
y los fixtures deterministas de INT2-57 sin credenciales ni proveedores externos.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

# Fixtures estables de INT2-36 / INT2-57
CAMPUS_SAN_FRANCISCO = "11111111-1111-4111-8111-111111111111"
CAFETERIA_CENTRAL = "44444444-4444-4444-8444-444444444444"
CAFETERIA_BIBLIOTECA = "44444444-4444-4444-8444-444444444445"
PRODUCTO_AMERICANO = "33333333-3333-4333-8333-333333333333"
OFERTA_AMERICANO_CENTRAL = "55555555-5555-4555-8555-555555555501"
OFERTA_AMERICANO_BIBLIOTECA = "55555555-5555-4555-8555-555555555508"

CLIENTE_A_ID = "66666666-6666-4666-8666-666666666601"
CLIENTE_A_EMAIL = "comprador@cloudcoffee.dev"
CLIENTE_B_EMAIL = "comprador.b@cloudcoffee.dev"
CAJERO_CENTRAL_EMAIL = "cajero.central@cloudcoffee.dev"
CAJERO_BIBLIOTECA_EMAIL = "cajero.biblioteca@cloudcoffee.dev"


@dataclass
class HttpResponse:
    status: int
    headers: dict[str, str]
    body_text: str
    body_json: Any


class ApiClient:
    """Cliente HTTP mínimo sobre stdlib con trazabilidad y manejo uniforme de errores."""

    def __init__(self, base_url: str, timeout: float = 15.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def request(
        self,
        method: str,
        path: str,
        *,
        token: str | None = None,
        body: Any = None,
        idempotency_key: str | None = None,
        trace_id: str | None = None,
    ) -> HttpResponse:
        url = f"{self.base_url}{path}"
        headers: dict[str, str] = {
            "Accept": "application/json",
            "X-Trace-Id": trace_id or uuid.uuid4().hex,
        }
        data: bytes | None = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        if idempotency_key is not None:
            headers["Idempotency-Key"] = idempotency_key

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                hdrs = {k.lower(): v for k, v in resp.headers.items()}
                return HttpResponse(resp.status, hdrs, raw, _parse_json(raw))
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8")
            hdrs = {k.lower(): v for k, v in err.headers.items()}
            return HttpResponse(err.code, hdrs, raw, _parse_json(raw))


def _parse_json(raw: str) -> Any:
    if not raw or not raw.strip():
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


def assert_eq(actual: Any, expected: Any, msg: str) -> None:
    if actual != expected:
        raise AssertionError(f"{msg}: esperado={expected!r}, actual={actual!r}")


def assert_true(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(msg)


class ComposeDbInspector:
    """Consulta PostgreSQL de cada servicio vía docker compose para verificar invariantes internos."""

    def __init__(self, project_root: Path, env_file: Path, enabled: bool) -> None:
        self.project_root = project_root
        self.env_file = env_file
        self.enabled = enabled

    def query_scalar(self, db_service: str, sql: str) -> str:
        if not self.enabled:
            raise RuntimeError("ComposeDbInspector deshabilitado")
        cmd = [
            "docker",
            "compose",
            "--project-directory",
            str(self.project_root),
            "--env-file",
            str(self.env_file),
            "exec",
            "-T",
            db_service,
            "sh",
            "-c",
            f'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "{sql}"',
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0:
            raise RuntimeError(
                f"Error consultando {db_service}: {res.stderr.strip() or res.stdout.strip()}"
            )
        return res.stdout.strip()

    def query_rows(self, db_service: str, sql: str) -> list[list[str]]:
        raw = self.query_scalar(db_service, sql)
        if not raw:
            return []
        return [line.split("|") for line in raw.splitlines() if line.strip()]

    def poll_until(
        self,
        description: str,
        predicate,
        *,
        timeout_seconds: float = 20.0,
        interval_seconds: float = 0.25,
    ) -> Any:
        deadline = time.monotonic() + timeout_seconds
        last_val = None
        while time.monotonic() < deadline:
            last_val = predicate()
            if last_val:
                return last_val
            time.sleep(interval_seconds)
        raise AssertionError(
            f"Timeout ({timeout_seconds}s) esperando: {description} (último valor={last_val!r})"
        )


def login(client: ApiClient, email: str, password: str) -> str:
    deadline = time.monotonic() + 70.0
    while True:
        resp = client.request("POST", "/v1/auth/login", body={"email": email, "password": password})
        if resp.status == 429 and time.monotonic() < deadline:
            retry_after = int(resp.headers.get("retry-after", "5"))
            time.sleep(min(max(retry_after, 1), 15))
            continue
        assert_eq(resp.status, 200, f"Login de {email}")
        token = (resp.body_json or {}).get("accessToken")
        assert_true(bool(token), f"accessToken ausente para {email}")
        return token


def wait_for_gateway(client: ApiClient, timeout_seconds: float = 30.0) -> None:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        try:
            resp = client.request("GET", "/actuator/health")
            if resp.status == 200 and (resp.body_json or {}).get("status") == "UP":
                return
        except OSError:
            pass
        time.sleep(0.5)
    raise AssertionError("API Gateway no respondió UP dentro del tiempo límite")


def get_offer_stock_from_catalog(client: ApiClient, campus_id: str, oferta_id: str) -> tuple[int, Decimal]:
    resp = client.request(
        "GET",
        f"/v1/catalog/productos/{PRODUCTO_AMERICANO}/ofertas?campusId={campus_id}",
    )
    assert_eq(resp.status, 200, "Consulta pública de ofertas en Catalog")
    ofertas = resp.body_json or []
    for oferta in ofertas:
        if oferta.get("id") == oferta_id:
            return int(oferta["stock"]), Decimal(str(oferta["price"]))
    raise AssertionError(f"Oferta {oferta_id} no encontrada en Catalog público")


def run_creation_stage(
    client: ApiClient,
    db: ComposeDbInspector,
    tokens: dict[str, str],
) -> dict[str, Any]:
    print("==> [Etapa 1] Creación de compra multi-cafetería, reserva y seguridad")

    stock_central_inicial, precio_central = get_offer_stock_from_catalog(
        client, CAMPUS_SAN_FRANCISCO, OFERTA_AMERICANO_CENTRAL
    )
    stock_biblio_inicial, precio_biblio = get_offer_stock_from_catalog(
        client, CAMPUS_SAN_FRANCISCO, OFERTA_AMERICANO_BIBLIOTECA
    )
    assert_true(stock_central_inicial >= 2, f"Stock insuficiente en Central: {stock_central_inicial}")
    assert_true(stock_biblio_inicial >= 1, f"Stock insuficiente en Biblioteca: {stock_biblio_inicial}")

    if db.enabled:
        db_stock_central = int(
            db.query_scalar(
                "catalog-db",
                f"SELECT stock FROM offer WHERE id = '{OFERTA_AMERICANO_CENTRAL}'",
            )
        )
        db_stock_biblio = int(
            db.query_scalar(
                "catalog-db",
                f"SELECT stock FROM offer WHERE id = '{OFERTA_AMERICANO_BIBLIOTECA}'",
            )
        )
        assert_eq(db_stock_central, stock_central_inicial, "Stock DB Central coincide con API")
        assert_eq(db_stock_biblio, stock_biblio_inicial, "Stock DB Biblioteca coincide con API")

    # Cliente no envía precios ni totales: el servidor cotiza desde Catalog.
    payload_compra = {
        "items": [
            {"ofertaId": OFERTA_AMERICANO_CENTRAL, "cantidad": 2},
            {"ofertaId": OFERTA_AMERICANO_BIBLIOTECA, "cantidad": 1},
        ]
    }
    compra_key = str(uuid.uuid4())
    trace_compra = uuid.uuid4().hex
    resp = client.request(
        "POST",
        "/v1/compras",
        token=tokens["cliente_a"],
        body=payload_compra,
        idempotency_key=compra_key,
        trace_id=trace_compra,
    )
    assert_eq(resp.status, 201, "Creación de compra multi-cafetería")
    compra = resp.body_json
    compra_id = compra["compraId"]
    total_esperado = precio_central * 2 + precio_biblio * 1
    assert_eq(Decimal(str(compra["montoTotal"])), total_esperado, "Monto total calculado por servidor")
    assert_eq(compra["moneda"], "CLP", "Moneda de la compra")
    assert_eq(compra["clienteId"], CLIENTE_A_ID, "Propietario de la compra")

    ordenes = compra["ordenes"]
    assert_eq(len(ordenes), 2, "Debe crearse exactamente 1 orden por cafetería")
    orden_central = next(o for o in ordenes if o["cafeteriaId"] == CAFETERIA_CENTRAL)
    orden_biblio = next(o for o in ordenes if o["cafeteriaId"] == CAFETERIA_BIBLIOTECA)
    assert_eq(Decimal(str(orden_central["montoTotal"])), precio_central * 2, "Subtotal orden Central")
    assert_eq(Decimal(str(orden_biblio["montoTotal"])), precio_biblio * 1, "Subtotal orden Biblioteca")

    # Si alguna orden quedó en revisión, se resuelve vía endpoint real del cliente autorizado.
    if compra["estado"] == "revision_requerida":
        unauth_rev = client.request(
            "POST",
            f"/v1/compras/{compra_id}/confirmar",
            token=tokens["cliente_b"],
            idempotency_key=str(uuid.uuid4()),
        )
        assert_eq(unauth_rev.status, 404, "Otro usuario no puede confirmar revisión ajena")
        rev_resp = client.request(
            "POST",
            f"/v1/compras/{compra_id}/confirmar",
            token=tokens["cliente_a"],
            idempotency_key=str(uuid.uuid4()),
        )
        assert_eq(rev_resp.status, 200, "Confirmación de revisión requerida")
        compra = rev_resp.body_json

    assert_eq(compra["estado"], "pendiente_pago", "Compra lista para pago")
    assert_eq(orden_central["estado"], "pendiente_pago", "Orden Central en pendiente_pago")
    assert_eq(orden_biblio["estado"], "pendiente_pago", "Orden Biblioteca en pendiente_pago")

    # Stock reservado exactamente una vez.
    stock_central_reservado, _ = get_offer_stock_from_catalog(
        client, CAMPUS_SAN_FRANCISCO, OFERTA_AMERICANO_CENTRAL
    )
    stock_biblio_reservado, _ = get_offer_stock_from_catalog(
        client, CAMPUS_SAN_FRANCISCO, OFERTA_AMERICANO_BIBLIOTECA
    )
    assert_eq(stock_central_reservado, stock_central_inicial - 2, "Stock Central tras reserva")
    assert_eq(stock_biblio_reservado, stock_biblio_inicial - 1, "Stock Biblioteca tras reserva")

    if db.enabled:
        reservas_central = int(
            db.query_scalar(
                "catalog-db",
                f"SELECT COUNT(*) FROM stock_reservation WHERE order_id = '{orden_central['ordenId']}' AND status = 'RESERVED'",
            )
        )
        reservas_biblio = int(
            db.query_scalar(
                "catalog-db",
                f"SELECT COUNT(*) FROM stock_reservation WHERE order_id = '{orden_biblio['ordenId']}' AND status = 'RESERVED'",
            )
        )
        assert_eq(reservas_central, 1, "Reserva RESERVED registrada en catalog-db para Central")
        assert_eq(reservas_biblio, 1, "Reserva RESERVED registrada en catalog-db para Biblioteca")

    # Idempotencia en creación de compra (misma clave y cuerpo -> replay 201 sin descontar stock).
    replay = client.request(
        "POST",
        "/v1/compras",
        token=tokens["cliente_a"],
        body=payload_compra,
        idempotency_key=compra_key,
    )
    assert_eq(replay.status, 201, "Replay de compra con misma Idempotency-Key")
    assert_eq(replay.headers.get("idempotency-replayed"), "true", "Header Idempotency-Replayed")
    assert_eq(replay.body_json["compraId"], compra_id, "Mismo compraId en replay")
    assert_eq(
        get_offer_stock_from_catalog(client, CAMPUS_SAN_FRANCISCO, OFERTA_AMERICANO_CENTRAL)[0],
        stock_central_reservado,
        "Replay no vuelve a descontar stock Central",
    )

    # Misma clave con contenido diferente -> conflicto.
    conflict = client.request(
        "POST",
        "/v1/compras",
        token=tokens["cliente_a"],
        body={"items": [{"ofertaId": OFERTA_AMERICANO_CENTRAL, "cantidad": 3}]},
        idempotency_key=compra_key,
    )
    assert_true(conflict.status in (409, 422), f"Conflicto esperado por payload distinto: {conflict.status}")

    # Controles de seguridad previos al pago.
    assert_eq(
        client.request("GET", f"/v1/compras/{compra_id}", token=tokens["cliente_b"]).status,
        404,
        "Cliente B no puede consultar compra ajena",
    )
    assert_eq(
        client.request("GET", f"/v1/compras/{compra_id}", token="token.invalido.jwt").status,
        401,
        "Token inválido rechazado con 401",
    )
    assert_eq(
        client.request(
            "POST",
            f"/v1/orders/{orden_central['ordenId']}/listo",
            token=tokens["cajero_central"],
            idempotency_key=str(uuid.uuid4()),
        ).status,
        409,
        "No se puede preparar una orden antes del pago",
    )

    print(
        f"    OK compraId={compra_id} total={total_esperado} CLP | "
        f"stock Central {stock_central_inicial}->{stock_central_reservado}, "
        f"Biblioteca {stock_biblio_inicial}->{stock_biblio_reservado}"
    )

    return {
        "compra_id": compra_id,
        "total_esperado": total_esperado,
        "orden_central_id": orden_central["ordenId"],
        "orden_biblio_id": orden_biblio["ordenId"],
        "stock_central_inicial": stock_central_inicial,
        "stock_central_reservado": stock_central_reservado,
        "stock_biblio_inicial": stock_biblio_inicial,
        "stock_biblio_reservado": stock_biblio_reservado,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Prueba integrada E2E flujo aprobado INT2-82")
    parser.add_argument(
        "--base-url",
        default=os.environ.get("E2E_BASE_URL", f"http://127.0.0.1:{os.environ.get('API_GATEWAY_PORT', '18080')}"),
    )
    parser.add_argument(
        "--seed-password",
        default=os.environ.get("E2E_SEED_PASSWORD", "CafeDemo123!"),
    )
    parser.add_argument(
        "--no-compose-db",
        action="store_true",
        help="Omite consultas directas vía docker compose exec a PostgreSQL",
    )
    args = parser.parse_args()

    project_root = Path(__file__).resolve().parents[1]
    env_file = Path(os.environ.get("SMOKE_ENV_FILE", project_root / ".env"))
    client = ApiClient(args.base_url)
    db = ComposeDbInspector(project_root, env_file, enabled=not args.no_compose_db)

    wait_for_gateway(client)
    tokens = {
        "cliente_a": login(client, CLIENTE_A_EMAIL, args.seed_password),
        "cliente_b": login(client, CLIENTE_B_EMAIL, args.seed_password),
        "cajero_central": login(client, CAJERO_CENTRAL_EMAIL, args.seed_password),
        "cajero_biblio": login(client, CAJERO_BIBLIOTECA_EMAIL, args.seed_password),
    }

    run_creation_stage(client, db, tokens)
    print("==> Etapa 1 completada correctamente")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except AssertionError as exc:
        print(f"FALLO E2E: {exc}", file=sys.stderr)
        raise SystemExit(1)
