#!/usr/bin/env python3
"""Prueba integrada E2E de fallos, compensaciones e idempotencia (INT2-83).

Reutiliza la infraestructura de scripts/e2e_approved_purchase.py sobre Docker Compose
(api-gateway, auth-service, catalog-service, order-service, RabbitMQ y PostgreSQL)
para validar pago rechazado, pago pendiente, cancelación concurrente y caída de RabbitMQ.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid
from typing import Any

from e2e_approved_purchase import (
    ApiClient,
    CAFETERIA_BIBLIOTECA,
    CAFETERIA_CENTRAL,
    CAJERO_BIBLIOTECA_EMAIL,
    CAJERO_CENTRAL_EMAIL,
    CAMPUS_SAN_FRANCISCO,
    CLIENTE_A_EMAIL,
    CLIENTE_A_ID,
    CLIENTE_B_EMAIL,
    ComposeDbInspector,
    OFERTA_AMERICANO_BIBLIOTECA,
    OFERTA_AMERICANO_CENTRAL,
    assert_eq,
    assert_true,
    login,
    wait_for_gateway,
)

PRODUCTO_CAPPUCCINO = "33333333-3333-4333-8333-333333333334"
OFERTA_CAPPUCCINO_CENTRAL = "55555555-5555-4555-8555-555555555502"
OFERTA_CAPPUCCINO_BIBLIOTECA = "55555555-5555-4555-8555-555555555509"


def _get_offer_stock(client: ApiClient, oferta_id: str) -> tuple[int, Decimal]:
    resp = client.request(
        "GET",
        f"/v1/catalog/productos/{PRODUCTO_CAPPUCCINO}/ofertas?campusId={CAMPUS_SAN_FRANCISCO}",
    )
    assert_eq(resp.status, 200, "Consulta pública de ofertas Cappuccino")
    for oferta in resp.body_json or []:
        if oferta.get("id") == oferta_id:
            return int(oferta["stock"]), Decimal(str(oferta["price"]))
    raise AssertionError(f"Oferta {oferta_id} no encontrada en Catalog público")


def _create_multi_cafeteria_purchase(
    client: ApiClient,
    db: ComposeDbInspector,
    tokens: dict[str, str],
) -> dict[str, Any]:
    stock_central_inicial, precio_central = _get_offer_stock(client, OFERTA_CAPPUCCINO_CENTRAL)
    stock_biblio_inicial, precio_biblio = _get_offer_stock(client, OFERTA_CAPPUCCINO_BIBLIOTECA)
    assert_true(stock_central_inicial >= 2, f"Stock insuficiente en Central: {stock_central_inicial}")
    assert_true(stock_biblio_inicial >= 1, f"Stock insuficiente en Biblioteca: {stock_biblio_inicial}")

    resp = client.request(
        "POST",
        "/v1/compras",
        token=tokens["cliente_a"],
        body={
            "items": [
                {"ofertaId": OFERTA_CAPPUCCINO_CENTRAL, "cantidad": 2},
                {"ofertaId": OFERTA_CAPPUCCINO_BIBLIOTECA, "cantidad": 1},
            ]
        },
        idempotency_key=str(uuid.uuid4()),
    )
    assert_eq(resp.status, 201, "Creación de compra para escenario de fallo")
    compra = resp.body_json
    compra_id = compra["compraId"]
    total_esperado = precio_central * 2 + precio_biblio * 1
    assert_eq(Decimal(str(compra["montoTotal"])), total_esperado, "Monto calculado por servidor")
    assert_eq(compra["clienteId"], CLIENTE_A_ID, "Propietario correcto")

    orden_central = next(o for o in compra["ordenes"] if o["cafeteriaId"] == CAFETERIA_CENTRAL)
    orden_biblio = next(o for o in compra["ordenes"] if o["cafeteriaId"] == CAFETERIA_BIBLIOTECA)

    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_CENTRAL)[0],
        stock_central_inicial - 2,
        "Stock Central reservado",
    )
    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_BIBLIOTECA)[0],
        stock_biblio_inicial - 1,
        "Stock Biblioteca reservado",
    )

    if db.enabled:
        assert_eq(
            int(
                db.query_scalar(
                    "catalog-db",
                    f"SELECT COUNT(*) FROM stock_reservation "
                    f"WHERE order_id IN ('{orden_central['ordenId']}', '{orden_biblio['ordenId']}') "
                    f"AND status = 'RESERVED'",
                )
            ),
            2,
            "Ambas reservas quedan RESERVED",
        )

    return {
        "compra_id": compra_id,
        "total_esperado": total_esperado,
        "orden_central_id": orden_central["ordenId"],
        "orden_biblio_id": orden_biblio["ordenId"],
        "stock_central_inicial": stock_central_inicial,
        "stock_biblio_inicial": stock_biblio_inicial,
    }


def _assert_outbox_published(
    db: ComposeDbInspector,
    entity_id: str,
    expected_types: list[str],
) -> list[list[str]]:
    if not db.enabled:
        return []
    sql = (
        f"SELECT event_type, publicado, event_id, cuerpo "
        f"FROM order_outbox WHERE cuerpo LIKE '%{entity_id}%'"
    )

    def _ready() -> bool:
        rows = db.query_rows("order-db", sql)
        if not rows or any(len(r) < 4 or r[1] != "t" for r in rows):
            return False
        found = {r[0] for r in rows}
        return all(t in found for t in expected_types)

    db.poll_until(f"outbox publicado {expected_types}", _ready, timeout_seconds=25.0)
    return db.query_rows("order-db", sql)


def run_rejected_payment_scenario(
    client: ApiClient,
    db: ComposeDbInspector,
    tokens: dict[str, str],
) -> None:
    print("==> [Escenario 1] Pago simulado RECHAZAR, liberación de stock e idempotencia")
    ctx = _create_multi_cafeteria_purchase(client, db, tokens)
    compra_id = ctx["compra_id"]

    pago_key = str(uuid.uuid4())
    resp = client.request(
        "POST",
        f"/v1/compras/{compra_id}/pago",
        token=tokens["cliente_a"],
        body={"escenario": "rechazar"},
        idempotency_key=pago_key,
    )
    assert_eq(resp.status, 201, "Simulación de pago rechazar")
    pago = resp.body_json
    pago_id = pago["pagoId"]
    assert_eq(pago["estado"], "rechazado", "Estado del pago rechazado")
    assert_eq(pago["motivo"], "rechazo_simulado", "Motivo del rechazo")
    assert_eq(Decimal(str(pago["montoTotal"])), ctx["total_esperado"], "Importe calculado por servidor")
    assert_eq(pago["simulado"], True, "Pago simulado")

    # Compra y órdenes canceladas; reservas liberadas y stock restaurado.
    compra_resp = client.request("GET", f"/v1/compras/{compra_id}", token=tokens["cliente_a"])
    assert_eq(compra_resp.status, 200, "Consulta de compra tras rechazo")
    compra = compra_resp.body_json
    assert_eq(compra["estado"], "cancelado", "Compra transiciona a cancelado tras rechazo")
    assert_eq(Decimal(str(compra["montoTotal"])), Decimal("0"), "Monto total en 0 tras cancelación por rechazo")
    for orden in compra["ordenes"]:
        assert_eq(orden["estado"], "cancelado", f"Orden {orden['ordenId']} en estado cancelado")

    if db.enabled:
        db.poll_until(
            "reservas liberadas (RELEASED) tras rechazo",
            lambda: int(
                db.query_scalar(
                    "catalog-db",
                    f"SELECT COUNT(*) FROM stock_reservation "
                    f"WHERE order_id IN ('{ctx['orden_central_id']}', '{ctx['orden_biblio_id']}') "
                    f"AND status = 'RELEASED'",
                )
            )
            == 2,
            timeout_seconds=20.0,
        )

    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_CENTRAL)[0],
        ctx["stock_central_inicial"],
        "Stock Central restaurado tras rechazo",
    )
    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_BIBLIOTECA)[0],
        ctx["stock_biblio_inicial"],
        "Stock Biblioteca restaurado tras rechazo",
    )

    # Repetición idempotente y bloqueo posterior.
    replay = client.request(
        "POST",
        f"/v1/compras/{compra_id}/pago",
        token=tokens["cliente_a"],
        body={"escenario": "rechazar"},
        idempotency_key=pago_key,
    )
    assert_eq(replay.status, 201, "Replay de pago rechazado")
    assert_eq(replay.headers.get("idempotency-replayed"), "true", "Idempotency-Replayed en rechazo")
    assert_eq(replay.body_json["pagoId"], pago_id, "Mismo pagoId en replay")
    assert_eq(
        client.request(
            "POST",
            f"/v1/compras/{compra_id}/pago",
            token=tokens["cliente_a"],
            body={"escenario": "aprobar"},
            idempotency_key=str(uuid.uuid4()),
        ).status,
        409,
        "No se puede aprobar una compra ya cancelada por rechazo",
    )
    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_CENTRAL)[0],
        ctx["stock_central_inicial"],
        "Stock Central no se libera dos veces",
    )

    if db.enabled:
        assert_eq(
            int(db.query_scalar("order-db", f"SELECT COUNT(*) FROM pagos WHERE compra_id = '{compra_id}'")),
            1,
            "Exactamente 1 pago registrado en order-db",
        )
        rows = _assert_outbox_published(
            db,
            compra_id,
            ["order.pago.resultado.v1", "order.compra.estado-cambiado.v1"],
        )
        rechazos = [
            r for r in rows
            if r[0] == "order.pago.resultado.v1"
            and json.loads(r[3]).get("payload", {}).get("estado") == "rechazado"
        ]
        assert_eq(len(rechazos), 1, "Exactamente 1 evento final de pago rechazado")

    print(f"    OK compraId={compra_id} pagoId={pago_id} estado=rechazado -> stock restaurado")


def run_pending_payment_scenario(
    client: ApiClient,
    db: ComposeDbInspector,
    tokens: dict[str, str],
) -> None:
    print("==> [Escenario 2] Pago simulado PENDIENTE, bloqueo de preparación/QR y reconsulta")
    ctx = _create_multi_cafeteria_purchase(client, db, tokens)
    compra_id = ctx["compra_id"]

    pago_key = str(uuid.uuid4())
    resp = client.request(
        "POST",
        f"/v1/compras/{compra_id}/pago",
        token=tokens["cliente_a"],
        body={"escenario": "pendiente"},
        idempotency_key=pago_key,
    )
    assert_eq(resp.status, 201, "Simulación de pago pendiente")
    pago = resp.body_json
    pago_id = pago["pagoId"]
    assert_eq(pago["estado"], "pendiente", "Pago queda en estado pendiente")

    # Stock permanece reservado (no confirmado), sin habilitar preparación ni QR.
    assert_eq(
        client.request(
            "POST",
            f"/v1/orders/{ctx['orden_central_id']}/listo",
            token=tokens["cajero_central"],
            idempotency_key=str(uuid.uuid4()),
        ).status,
        409,
        "Pago pendiente no habilita preparación",
    )
    assert_eq(
        client.request("GET", f"/v1/orders/{ctx['orden_central_id']}/qr", token=tokens["cliente_a"]).status,
        409,
        "Pago pendiente no habilita QR",
    )

    # Reconsulta de pago y compra.
    pago_get = client.request("GET", f"/v1/compras/{compra_id}/pago", token=tokens["cliente_a"])
    assert_eq(pago_get.status, 200, "Reconsulta de pago pendiente")
    assert_eq(pago_get.body_json["estado"], "pendiente", "Pago sigue pendiente en reconsulta")
    compra_get = client.request("GET", f"/v1/compras/{compra_id}", token=tokens["cliente_a"])
    assert_eq(compra_get.body_json["estado"], "pendiente_pago", "Compra no pasa a pagado con pago pendiente")

    # Replay idempotente y bloqueo de segundo pago distinto.
    replay = client.request(
        "POST",
        f"/v1/compras/{compra_id}/pago",
        token=tokens["cliente_a"],
        body={"escenario": "pendiente"},
        idempotency_key=pago_key,
    )
    assert_eq(replay.status, 201, "Replay de pago pendiente")
    assert_eq(replay.headers.get("idempotency-replayed"), "true", "Idempotency-Replayed en pendiente")
    assert_eq(replay.body_json["pagoId"], pago_id, "Mismo pagoId en replay pendiente")

    assert_eq(
        client.request(
            "POST",
            f"/v1/compras/{compra_id}/pago",
            token=tokens["cliente_a"],
            body={"escenario": "aprobar"},
            idempotency_key=str(uuid.uuid4()),
        ).status,
        409,
        "No se crea un segundo pago mientras existe intento pendiente",
    )

    if db.enabled:
        assert_eq(
            int(
                db.query_scalar(
                    "catalog-db",
                    f"SELECT COUNT(*) FROM stock_reservation "
                    f"WHERE order_id IN ('{ctx['orden_central_id']}', '{ctx['orden_biblio_id']}') "
                    f"AND status = 'CONFIRMED'",
                )
            ),
            0,
            "Pago pendiente nunca confirma definitivamente el stock",
        )
        assert_eq(
            int(db.query_scalar("order-db", f"SELECT COUNT(*) FROM pagos WHERE compra_id = '{compra_id}'")),
            1,
            "Sin pagos duplicados en escenario pendiente",
        )

    # Limpieza controlada: cancelar compra pendiente_pago vía API para devolver el stock reservado.
    cancel_resp = client.request(
        "POST",
        f"/v1/compras/{compra_id}/cancelar",
        token=tokens["cliente_a"],
        idempotency_key=str(uuid.uuid4()),
    )
    assert_eq(cancel_resp.status, 409, "Compra con pago pendiente no se cancela manualmente")
    print(f"    OK compraId={compra_id} pagoId={pago_id} estado=pendiente -> bloqueos verificados")


def run_cancellation_scenario(
    client: ApiClient,
    db: ComposeDbInspector,
    tokens: dict[str, str],
) -> None:
    print("==> [Escenario 3] Cancelación parcial, concurrente, seguridad y liberación única")
    ctx = _create_multi_cafeteria_purchase(client, db, tokens)
    compra_id = ctx["compra_id"]
    orden_central_id = ctx["orden_central_id"]
    orden_biblio_id = ctx["orden_biblio_id"]

    # Controles de acceso en cancelación.
    assert_eq(
        client.request(
            "POST",
            f"/v1/compras/{compra_id}/cancelar",
            token=tokens["cliente_b"],
            idempotency_key=str(uuid.uuid4()),
        ).status,
        404,
        "Otro cliente no puede cancelar compra ajena",
    )
    assert_eq(
        client.request(
            "POST",
            f"/v1/compras/{compra_id}/cancelar",
            token=tokens["cajero_central"],
            idempotency_key=str(uuid.uuid4()),
        ).status,
        403,
        "Cajero no puede cancelar compra del cliente",
    )

    # 1) Cancelación parcial de la orden de Biblioteca (devuelve OrdenResponse).
    cancel_biblio = client.request(
        "POST",
        f"/v1/orders/{orden_biblio_id}/cancelar",
        token=tokens["cliente_a"],
        idempotency_key=str(uuid.uuid4()),
    )
    assert_eq(cancel_biblio.status, 200, "Cancelación parcial de orden Biblioteca")
    assert_eq(cancel_biblio.body_json["estado"], "cancelado", "Orden Biblioteca cancelada")
    compra_parcial = client.request("GET", f"/v1/compras/{compra_id}", token=tokens["cliente_a"]).body_json
    assert_eq(compra_parcial["estado"], "pendiente_pago", "Compra sigue pendiente_pago por Central")
    biblio_state = next(
        o["estado"] for o in compra_parcial["ordenes"] if o["ordenId"] == orden_biblio_id
    )
    central_state = next(
        o["estado"] for o in compra_parcial["ordenes"] if o["ordenId"] == orden_central_id
    )
    assert_eq(biblio_state, "cancelado", "Orden Biblioteca cancelada en compra")
    assert_eq(central_state, "pendiente_pago", "Orden Central sigue pendiente_pago")
    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_BIBLIOTECA)[0],
        ctx["stock_biblio_inicial"],
        "Stock Biblioteca devuelto tras cancelación parcial",
    )

    # 2) Cancelaciones concurrentes sobre la compra restante (distintas claves idempotentes).
    def _cancel(_: int) -> int:
        return client.request(
            "POST",
            f"/v1/compras/{compra_id}/cancelar",
            token=tokens["cliente_a"],
            idempotency_key=str(uuid.uuid4()),
        ).status

    with ThreadPoolExecutor(max_workers=4) as pool:
        statuses = list(pool.map(_cancel, range(4)))
    assert_eq(statuses.count(200), 1, f"Exactamente 1 cancelación concurrente exitosa (statuses={statuses})")
    assert_true(all(s in (200, 409) for s in statuses), f"Resto de concurrentes conflictúan con 409: {statuses}")

    # Repetición de cancelación con nueva clave -> 409; stock Central devuelto una sola vez.
    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_CENTRAL)[0],
        ctx["stock_central_inicial"],
        "Stock Central devuelto exactamente una vez",
    )
    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_BIBLIOTECA)[0],
        ctx["stock_biblio_inicial"],
        "Stock Biblioteca sin doble devolución",
    )

    # No se puede pagar, preparar, obtener QR ni entregar después de cancelar.
    assert_eq(
        client.request(
            "POST",
            f"/v1/compras/{compra_id}/pago",
            token=tokens["cliente_a"],
            body={"escenario": "aprobar"},
            idempotency_key=str(uuid.uuid4()),
        ).status,
        409,
        "No se puede aprobar pago tras cancelar compra",
    )
    assert_eq(
        client.request(
            "POST",
            f"/v1/orders/{orden_central_id}/listo",
            token=tokens["cajero_central"],
            idempotency_key=str(uuid.uuid4()),
        ).status,
        409,
        "No se puede preparar orden cancelada",
    )
    assert_eq(
        client.request("GET", f"/v1/orders/{orden_central_id}/qr", token=tokens["cliente_a"]).status,
        409,
        "No se puede obtener QR de orden cancelada",
    )

    if db.enabled:
        rows = _assert_outbox_published(db, compra_id, ["order.compra.estado-cambiado.v1"])
        cancel_compra_evts = [
            r for r in rows
            if r[0] == "order.compra.estado-cambiado.v1"
            and json.loads(r[3]).get("payload", {}).get("estado") == "cancelado"
        ]
        assert_eq(len(cancel_compra_evts), 1, "Exactamente 1 evento final de compra cancelada")

    print(f"    OK compraId={compra_id} cancelación parcial + concurrente -> stock intacto")


def _compose_action(db: ComposeDbInspector, *args: str) -> None:
    cmd = [
        "docker",
        "compose",
        "--project-directory",
        str(db.project_root),
        "--env-file",
        str(db.env_file),
        *args,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(
            f"Error ejecutando docker compose {' '.join(args)}: {res.stderr.strip() or res.stdout.strip()}"
        )


def run_rabbitmq_outage_scenario(
    client: ApiClient,
    db: ComposeDbInspector,
    tokens: dict[str, str],
) -> None:
    if not db.enabled:
        print("==> [Escenario 4] Omitido (--no-compose-db activo)")
        return

    print("==> [Escenario 4] Caída de RabbitMQ, persistencia en outbox y recuperación tras reinicio")
    _compose_action(db, "pause", "rabbitmq")
    try:
        ctx = _create_multi_cafeteria_purchase(client, db, tokens)
        compra_id = ctx["compra_id"]

        # Pago rechazado mientras RabbitMQ está caído: la transacción local persiste junto al outbox.
        pago_resp = client.request(
            "POST",
            f"/v1/compras/{compra_id}/pago",
            token=tokens["cliente_a"],
            body={"escenario": "rechazar"},
            idempotency_key=str(uuid.uuid4()),
        )
        assert_eq(pago_resp.status, 201, "Pago rechazado persiste aunque RabbitMQ esté pausado")

        pending_rows = db.query_rows(
            "order-db",
            f"SELECT event_id, event_type, publicado FROM order_outbox "
            f"WHERE cuerpo LIKE '%{compra_id}%' ORDER BY created_at, event_id",
        )
        assert_true(len(pending_rows) >= 3, f"Eventos persistidos en outbox durante caída: {len(pending_rows)}")
        assert_true(
            all(r[2] == "f" for r in pending_rows),
            f"Eventos permanecen pendientes (publicado=FALSE) con RabbitMQ caído: {pending_rows}",
        )
        pending_ids = [r[0] for r in pending_rows]

        # Reiniciar order-service antes de restaurar RabbitMQ no debe perder los eventos pendientes.
        _compose_action(db, "restart", "order-service")
    finally:
        _compose_action(db, "unpause", "rabbitmq")

    # Esperar a que order-service esté saludable y publique exactamente los mismos event_id.
    db.poll_until(
        "order-service saludable tras reinicio",
        lambda: client.request("GET", f"/v1/compras/{compra_id}", token=tokens["cliente_a"]).status == 200,
        timeout_seconds=60.0,
        interval_seconds=0.5,
    )
    _assert_outbox_published(
        db,
        compra_id,
        ["order.compra.creada.v1", "order.pago.resultado.v1", "order.compra.estado-cambiado.v1"],
    )

    after_rows = db.query_rows(
        "order-db",
        f"SELECT event_id, publicado FROM order_outbox "
        f"WHERE cuerpo LIKE '%{compra_id}%' ORDER BY created_at, event_id",
    )
    after_ids = [r[0] for r in after_rows]
    assert_eq(after_ids, pending_ids, "Mismos eventId publicados tras restaurar RabbitMQ y reiniciar")
    assert_true(all(r[1] == "t" for r in after_rows), "Todos los eventos quedaron publicados")
    assert_eq(
        _get_offer_stock(client, OFERTA_CAPPUCCINO_CENTRAL)[0],
        ctx["stock_central_inicial"],
        "Stock Central restaurado tras recuperación",
    )
    print(f"    OK compraId={compra_id} ({len(pending_ids)} eventos recuperados sin pérdida ni duplicación)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Prueba E2E de fallos y compensaciones INT2-83")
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

    run_rejected_payment_scenario(client, db, tokens)
    run_pending_payment_scenario(client, db, tokens)
    run_cancellation_scenario(client, db, tokens)
    run_rabbitmq_outage_scenario(client, db, tokens)
    print("==> Escenarios E2E de fallos, compensaciones y RabbitMQ completados correctamente")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except AssertionError as exc:
        print(f"FALLO E2E: {exc}", file=sys.stderr)
        raise SystemExit(1)
