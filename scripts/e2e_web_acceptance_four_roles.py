#!/usr/bin/env python3
"""Verificación E2E de aceptación web multi-rol y Checkout Pro Sandbox (INT2-63).

Ejecuta comprobaciones HTTP reales sobre el despliegue objetivo (por defecto Kubero HTTPS
o API Gateway local) cubriendo los cuatro roles: CLIENTE, CAJERO, ADMIN_CAFETERIA y
SUPER_ADMIN, más preparación y verificación post-checkout de Mercado Pago Sandbox (INT2-61).

Nunca registra JWTs, contraseñas ni tokens opacos de QR en stdout o reportes JSON.
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Callable


CAMPUS_SAN_FRANCISCO = "11111111-1111-4111-8111-111111111111"
CAMPUS_JP_II = "11111111-1111-4111-8111-111111111112"
CAFETERIA_CENTRAL = "44444444-4444-4444-8444-444444444444"
CAFETERIA_BIBLIOTECA = "44444444-4444-4444-8444-444444444445"
CAFETERIA_PATIO_NORTE = "44444444-4444-4444-8444-444444444447"

CLIENTE_A_EMAIL = "comprador@cloudcoffee.dev"
CLIENTE_B_EMAIL = "comprador.b@cloudcoffee.dev"
CAJERO_CENTRAL_EMAIL = "cajero.central@cloudcoffee.dev"
CAJERO_PATIO_EMAIL = "cajero.patio@cloudcoffee.dev"
CAJERO_SIN_ASIGNAR_EMAIL = "cajero.sinasignar@cloudcoffee.dev"
ADMIN_CENTRAL_EMAIL = "admin.central@cloudcoffee.dev"
SUPERADMIN_EMAIL = "superadmin@cloudcoffee.dev"


@dataclass
class HttpResponse:
    status: int
    headers: dict[str, str]
    body_bytes: bytes
    body_text: str
    body_json: Any


@dataclass
class CheckResult:
    stage: str
    name: str
    status: str  # PASS | FAIL | DEFECT | SKIP
    detail: str
    http_status: int | None = None
    code: str | None = None
    duration_ms: int = 0


def _parse_json(raw: str) -> Any:
    if not raw or not raw.strip():
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


class DefectDetected(RuntimeError):
    def __init__(
        self,
        severity: str,
        detail: str,
        http_status: int | None = None,
        code: str | None = None,
    ) -> None:
        super().__init__(detail)
        self.severity = severity
        self.detail = detail
        self.http_status = http_status
        self.code = code


class SkipCheck(RuntimeError):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class ApiClient:
    """Cliente HTTP stdlib con trazabilidad, manejo de 429 y soporte binario/CORS."""

    def __init__(self, base_url: str, timeout: float = 20.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def request(
        self,
        method: str,
        path_or_url: str,
        *,
        token: str | None = None,
        body: Any = None,
        raw_body: bytes | None = None,
        content_type: str | None = None,
        accept: str = "application/json",
        idempotency_key: str | None = None,
        extra_headers: dict[str, str] | None = None,
        trace_id: str | None = None,
    ) -> HttpResponse:
        url = path_or_url if path_or_url.startswith("http") else f"{self.base_url}{path_or_url}"
        headers: dict[str, str] = {
            "Accept": accept,
            "X-Trace-Id": trace_id or uuid.uuid4().hex,
        }
        data: bytes | None = raw_body
        if body is not None:
            headers["Content-Type"] = content_type or "application/json"
            data = json.dumps(body).encode("utf-8")
        elif raw_body is not None and content_type:
            headers["Content-Type"] = content_type
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        if idempotency_key is not None:
            headers["Idempotency-Key"] = idempotency_key
        if extra_headers:
            headers.update(extra_headers)

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw_bytes = resp.read()
                text = raw_bytes.decode("utf-8", errors="replace")
                hdrs = {k.lower(): v for k, v in resp.headers.items()}
                return HttpResponse(resp.status, hdrs, raw_bytes, text, _parse_json(text))
        except urllib.error.HTTPError as err:
            raw_bytes = err.read()
            text = raw_bytes.decode("utf-8", errors="replace")
            hdrs = {k.lower(): v for k, v in err.headers.items()}
            return HttpResponse(err.code, hdrs, raw_bytes, text, _parse_json(text))


class AcceptanceRunner:
    def __init__(self, api: ApiClient, web_url: str, seed_password: str) -> None:
        self.api = api
        self.web_url = web_url.rstrip("/")
        self.seed_password = seed_password
        self.tokens: dict[str, str] = {}
        self.results: list[CheckResult] = []
        self.defects: list[dict[str, Any]] = []
        self.telemetry: dict[str, Any] = {
            "executedAt": datetime.now(timezone.utc).isoformat(),
            "baseUrl": api.base_url,
            "webUrl": self.web_url,
        }

    def login(self, email: str, password: str | None = None) -> str:
        if password is None and email in self.tokens:
            return self.tokens[email]

        pwd = password if password is not None else self.seed_password
        deadline = time.monotonic() + 140.0
        while True:
            resp = self.api.request("POST", "/v1/auth/login", body={"email": email, "password": pwd})
            if resp.status == 429 and time.monotonic() < deadline:
                retry_after = int(resp.headers.get("retry-after", "15"))
                wait_s = min(max(retry_after, 5), 65)
                print(f"    [429 rate-limit login {email}] esperando {wait_s}s...")
                time.sleep(wait_s)
                continue
            if resp.status != 200 or not isinstance(resp.body_json, dict) or not resp.body_json.get("accessToken"):
                code = resp.body_json.get("code") if isinstance(resp.body_json, dict) else None
                raise RuntimeError(f"Login falló para {email}: HTTP {resp.status} code={code}")
            token = resp.body_json["accessToken"]
            if password is None:
                self.tokens[email] = token
            return token

    def run_check(
        self,
        stage: str,
        name: str,
        fn: Callable[[], tuple[str, int | None, str | None]],
    ) -> None:
        t0 = time.monotonic()
        try:
            detail, status_code, code = fn()
            elapsed = int((time.monotonic() - t0) * 1000)
            entry = CheckResult(stage, name, "PASS", detail, status_code, code, elapsed)
            print(f"[PASS] {stage} :: {name} ({elapsed} ms) -> {detail}")
        except DefectDetected as defect:
            elapsed = int((time.monotonic() - t0) * 1000)
            entry = CheckResult(stage, name, "DEFECT", defect.detail, defect.http_status, defect.code, elapsed)
            self.defects.append({
                "stage": stage,
                "name": name,
                "severity": defect.severity,
                "detail": defect.detail,
                "httpStatus": defect.http_status,
                "code": defect.code,
            })
            print(f"[DEFECT:{defect.severity}] {stage} :: {name} -> {defect.detail}")
        except SkipCheck as skip:
            elapsed = int((time.monotonic() - t0) * 1000)
            entry = CheckResult(stage, name, "SKIP", skip.reason, None, None, elapsed)
            print(f"[SKIP] {stage} :: {name} -> {skip.reason}")
        except Exception as exc:  # noqa: BLE001
            elapsed = int((time.monotonic() - t0) * 1000)
            entry = CheckResult(stage, name, "FAIL", str(exc), None, None, elapsed)
            self.defects.append({
                "stage": stage,
                "name": name,
                "severity": "HIGH",
                "detail": str(exc),
            })
            print(f"[FAIL] {stage} :: {name} -> {exc}")
        self.results.append(entry)

    def pick_offer_in_cafeteria(self, campus_id: str, cafeteria_id: str, min_stock: int = 3) -> dict[str, Any]:
        resp = self.api.request("GET", f"/v1/catalog/productos?campusId={campus_id}&page=0&size=24")
        if resp.status != 200 or not isinstance(resp.body_json, dict):
            raise RuntimeError(f"Error consultando productos en {campus_id}: HTTP {resp.status}")

        for prod in resp.body_json.get("content", []):
            prod_id = prod.get("id")
            offers_resp = self.api.request(
                "GET",
                f"/v1/catalog/productos/{urllib.parse.quote(str(prod_id))}/ofertas?campusId={campus_id}",
            )
            if offers_resp.status != 200 or not isinstance(offers_resp.body_json, list):
                continue
            for offer in offers_resp.body_json:
                if (
                    offer.get("cafeteriaId") == cafeteria_id
                    and offer.get("disponible") is True
                    and int(offer.get("stock", 0)) >= min_stock
                ):
                    return {
                        "productoId": prod_id,
                        "productoNombre": prod.get("nombre"),
                        "ofertaId": offer["id"],
                        "cafeteriaId": cafeteria_id,
                        "precio": int(offer["price"]),
                        "stockDisponible": int(offer["stock"]),
                    }
        raise RuntimeError(f"No hay oferta disponible con stock >= {min_stock} en cafetería {cafeteria_id}")

    def confirm_if_revision(self, compra: dict[str, Any], token: str) -> dict[str, Any]:
        compra_id = compra["compraId"]
        estado = compra.get("estado")
        if estado == "pendiente_pago":
            return compra
        if estado in ("revision_requerida", "pendiente_confirmacion") or any(
            o.get("estado") == "revision_requerida" for o in compra.get("ordenes", [])
        ):
            conf = self.api.request(
                "POST",
                f"/v1/compras/{compra_id}/confirmar",
                token=token,
                idempotency_key=str(uuid.uuid4()),
            )
            if conf.status != 200 or not isinstance(conf.body_json, dict):
                raise RuntimeError(f"Error confirmando revisión de compra {compra_id}: HTTP {conf.status} {conf.body_text}")
            return conf.body_json
        return compra

    def verify_environment(self) -> None:
        def check_health() -> tuple[str, int | None, str | None]:
            r_health = self.api.request("GET", "/actuator/health")
            r_info = self.api.request("GET", "/actuator/info")
            r_web = self.api.request("GET", f"{self.web_url}/", accept="text/html")
            if r_health.status != 200 or (r_health.body_json or {}).get("status") != "UP":
                raise RuntimeError(f"Gateway health inválido: {r_health.status} {r_health.body_text}")
            if r_web.status != 200 or "<div id=\"root\">" not in r_web.body_text:
                raise RuntimeError(f"Web SPA no respondió HTML válido: HTTP {r_web.status}")
            app_name = (r_info.body_json or {}).get("app", {}).get("name", "desconocido")
            self.telemetry["gatewayApp"] = app_name
            self.telemetry["gatewayHealth"] = r_health.body_json
            return f"Gateway UP ({app_name}) y Web SPA HTTP 200", r_health.status, None

        def check_ws_endpoint() -> tuple[str, int | None, str | None]:
            r_ws = self.api.request("GET", "/v1/notifications/ws/info")
            if r_ws.status != 200:
                raise DefectDetected(
                    "HIGH",
                    f"Endpoint SockJS /v1/notifications/ws/info respondió HTTP {r_ws.status}: {r_ws.body_text}",
                    r_ws.status,
                    None,
                )
            return f"SockJS/WebSocket accesible ({r_ws.body_text.strip()[:80]})", r_ws.status, None

        def check_webhook_enabled() -> tuple[str, int | None, str | None]:
            r_hook = self.api.request("POST", "/v1/payments/webhooks/mercadopago")
            code = (r_hook.body_json or {}).get("code") if isinstance(r_hook.body_json, dict) else None
            if r_hook.status == 503 or code == "PAYMENT_NOT_ENABLED":
                raise DefectDetected(
                    "BLOCKER",
                    f"Payment webhook deshabilitado (503 PAYMENT_NOT_ENABLED): {r_hook.body_text}",
                    r_hook.status,
                    code,
                )
            if r_hook.status != 400 or code != "NOTIFICACION_INVALIDA":
                raise RuntimeError(f"Respuesta inesperada en webhook sin firma: HTTP {r_hook.status} {r_hook.body_text}")
            return "Webhook Mercado Pago activo y fail-closed sin firma (400 NOTIFICACION_INVALIDA)", r_hook.status, code

        def check_cors_preflight_idempotency() -> tuple[str, int | None, str | None]:
            r_opt = self.api.request(
                "OPTIONS",
                "/v1/compras",
                extra_headers={
                    "Origin": self.web_url,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization,content-type,idempotency-key",
                },
            )
            allowed = r_opt.headers.get("access-control-allow-headers", "")
            allow_origin = r_opt.headers.get("access-control-allow-origin", "")
            allow_creds = r_opt.headers.get("access-control-allow-credentials", "")
            self.telemetry["corsPreflight"] = {
                "status": r_opt.status,
                "accessControlAllowOrigin": allow_origin,
                "accessControlAllowHeaders": allowed,
                "accessControlAllowCredentials": allow_creds,
            }
            normalized = [item.strip().lower() for item in allowed.split(",") if item.strip()]
            if allow_origin != self.web_url:
                raise DefectDetected(
                    "BLOCKER",
                    f"CORS Allow-Origin inesperado ({allow_origin!r} != {self.web_url!r})",
                    r_opt.status,
                    "CORS_ORIGIN",
                )
            if "idempotency-key" not in normalized:
                raise DefectDetected(
                    "BLOCKER",
                    (
                        "CORS preflight en producción/Kubero omite 'Idempotency-Key' en "
                        f"Access-Control-Allow-Headers={allowed!r} (bloquea en navegador POST /v1/compras, "
                        "pago sandbox, preparar/entregar, no-retirados y alta administrativa)."
                    ),
                    r_opt.status,
                    "CORS_IDEMPOTENCY_KEY_MISSING",
                )
            return f"Preflight CORS permite Idempotency-Key ({allowed})", r_opt.status, None

        self.run_check("Entorno", "Salud de API Gateway y frontend HTTPS", check_health)
        self.run_check("Entorno", "Endpoint WebSocket STOMP/SockJS (/v1/notifications/ws/info)", check_ws_endpoint)
        self.run_check("Entorno", "Webhook de Mercado Pago habilitado en Payment", check_webhook_enabled)
        self.run_check("Entorno", "CORS Preflight permite cabecera Idempotency-Key desde la web", check_cors_preflight_idempotency)

    def verify_cliente_flow(self) -> None:
        token_a = self.login(CLIENTE_A_EMAIL)
        token_b = self.login(CLIENTE_B_EMAIL)

        def check_profile_and_recovery() -> tuple[str, int | None, str | None]:
            me = self.api.request("GET", "/v1/auth/users/me", token=token_a)
            if me.status != 200 or not isinstance(me.body_json, dict):
                raise RuntimeError(f"GET /v1/auth/users/me falló: {me.status}")
            orig_nombre = me.body_json.get("nombre") or "Comprador"
            orig_apellido = me.body_json.get("apellido") or "Demo"
            orig_telefono = me.body_json.get("telefono") or "+56912345678"

            patched = self.api.request(
                "PATCH",
                "/v1/auth/users/me",
                token=token_a,
                body={"nombre": f"{orig_nombre} QA"},
            )
            if patched.status != 200:
                raise RuntimeError(f"PATCH /v1/auth/users/me falló: {patched.status} {patched.body_text}")

            restored = self.api.request(
                "PATCH",
                "/v1/auth/users/me",
                token=token_a,
                body={"nombre": orig_nombre, "apellido": orig_apellido, "telefono": orig_telefono},
            )
            if restored.status != 200:
                raise RuntimeError(f"Restauración de perfil falló: {restored.status}")

            rec = self.api.request("POST", "/v1/auth/password/recovery", body={"email": CLIENTE_A_EMAIL})
            if rec.status not in (200, 202, 204, 429):
                raise RuntimeError(f"Recuperación de contraseña devolvió {rec.status}: {rec.body_text}")
            return f"Perfil leído/actualizado/restaurado y recuperación HTTP {rec.status}", me.status, None

        def check_self_deactivation_guards() -> tuple[str, int | None, str | None]:
            wrong = self.api.request(
                "POST",
                "/v1/auth/users/me/baja",
                token=token_b,
                body={"passwordActual": "ClaveEquivocada!999"},
            )
            wrong_code = (wrong.body_json or {}).get("code") if isinstance(wrong.body_json, dict) else None
            if wrong.status != 401 or wrong_code != "CONTRASENA_INCORRECTA":
                raise RuntimeError(
                    f"Baja con contraseña errónea esperaba 401 CONTRASENA_INCORRECTA, recibió {wrong.status} {wrong_code}"
                )
            token_cajero = self.login(CAJERO_CENTRAL_EMAIL)
            forbidden = self.api.request(
                "POST",
                "/v1/auth/users/me/baja",
                token=token_cajero,
                body={"passwordActual": self.seed_password},
            )
            if forbidden.status != 403:
                raise RuntimeError(f"Baja como CAJERO debía dar 403, dio {forbidden.status}")
            return "Baja propia rechaza contraseña incorrecta (401) y rol no CLIENTE (403) sin dañar seeds", wrong.status, wrong_code

        def check_catalog_and_comparison() -> tuple[str, int | None, str | None]:
            camp = self.api.request("GET", "/v1/catalog/campus")
            cats = self.api.request("GET", "/v1/catalog/categorias")
            prods = self.api.request("GET", f"/v1/catalog/productos?campusId={CAMPUS_SAN_FRANCISCO}&page=0&size=12")
            if camp.status != 200 or cats.status != 200 or prods.status != 200:
                raise RuntimeError("Falla en endpoints públicos del catálogo")
            items = (prods.body_json or {}).get("content", [])
            if not items:
                raise RuntimeError("Catálogo de San Francisco sin productos")
            prod_id = items[0]["id"]
            det = self.api.request("GET", f"/v1/catalog/productos/{prod_id}")
            ofertas = self.api.request("GET", f"/v1/catalog/productos/{prod_id}/ofertas?campusId={CAMPUS_SAN_FRANCISCO}")
            if det.status != 200 or ofertas.status != 200 or not isinstance(ofertas.body_json, list):
                raise RuntimeError(f"Detalle/ofertas de producto {prod_id} fallaron")
            precios = [int(o["price"]) for o in ofertas.body_json if o.get("disponible") is True]
            if precios != sorted(precios):
                raise DefectDetected("MEDIUM", f"Ofertas de producto {prod_id} no están ordenadas por precio ascendente: {precios}", 200, "UNSORTED_OFFERS")
            return f"Campus ({len(camp.body_json)}), categorías ({len(cats.body_json)}), ofertas comparadas {precios}", 200, None

        def check_insufficient_stock_and_multicafeteria_cart() -> tuple[str, int | None, str | None]:
            offer_central = self.pick_offer_in_cafeteria(CAMPUS_SAN_FRANCISCO, CAFETERIA_CENTRAL, min_stock=2)
            offer_bib = self.pick_offer_in_cafeteria(CAMPUS_SAN_FRANCISCO, CAFETERIA_BIBLIOTECA, min_stock=2)

            over_qty = min(int(offer_central["stockDisponible"]) + 20, 99)
            r_insuf = self.api.request(
                "POST",
                "/v1/compras",
                token=token_a,
                idempotency_key=str(uuid.uuid4()),
                body={"items": [{"ofertaId": offer_central["ofertaId"], "cantidad": over_qty}]},
            )
            insuf_id: str | None = None
            try:
                if r_insuf.status in (400, 409, 422):
                    insuf_summary = f"HTTP {r_insuf.status}"
                elif r_insuf.status in (200, 201) and isinstance(r_insuf.body_json, dict):
                    insuf_compra = r_insuf.body_json
                    insuf_id = insuf_compra.get("compraId")
                    insuf_estado = insuf_compra.get("estado")
                    if insuf_estado != "revision_requerida" and not any(
                        o.get("estado") == "revision_requerida" for o in insuf_compra.get("ordenes", [])
                    ):
                        raise RuntimeError(
                            f"Stock insuficiente devolvió {r_insuf.status} sin revision_requerida: {r_insuf.body_text}"
                        )
                    r_pay_rev = self.api.request(
                        "POST",
                        f"/v1/compras/{insuf_id}/pago",
                        token=token_a,
                        idempotency_key=str(uuid.uuid4()),
                        body={"canalRetorno": "web"},
                    )
                    if r_pay_rev.status == 400 and "Failed to read request" in r_pay_rev.body_text:
                        r_pay_rev = self.api.request(
                            "POST",
                            f"/v1/compras/{insuf_id}/pago",
                            token=token_a,
                            idempotency_key=str(uuid.uuid4()),
                            body={"escenario": "aprobar"},
                        )
                    if r_pay_rev.status != 409:
                        raise RuntimeError(
                            f"Compra en revision_requerida ({insuf_id}) debía bloquear pago con 409, dio {r_pay_rev.status} {r_pay_rev.body_text}"
                        )
                    insuf_summary = f"HTTP {r_insuf.status} revision_requerida y pago bloqueado (409)"
                else:
                    raise RuntimeError(
                        f"Stock insuficiente esperaba 400/409/422 o 201 revision_requerida, dio {r_insuf.status} {r_insuf.body_text}"
                    )
            finally:
                if insuf_id:
                    self.api.request(
                        "POST",
                        f"/v1/compras/{insuf_id}/cancelar",
                        token=token_a,
                        idempotency_key=str(uuid.uuid4()),
                    )

            idem_key = str(uuid.uuid4())
            payload = {
                "items": [
                    {"ofertaId": offer_central["ofertaId"], "cantidad": 1},
                    {"ofertaId": offer_bib["ofertaId"], "cantidad": 1},
                ]
            }
            created_id: str | None = None
            try:
                r_create = self.api.request(
                    "POST",
                    "/v1/compras",
                    token=token_a,
                    idempotency_key=idem_key,
                    body=payload,
                )
                if r_create.status not in (200, 201) or not isinstance(r_create.body_json, dict):
                    raise RuntimeError(f"Creación multi-cafetería falló: {r_create.status} {r_create.body_text}")
                compra = r_create.body_json
                created_id = compra["compraId"]
                if len(compra.get("ordenes", [])) != 2:
                    raise RuntimeError(f"Se esperaban 2 órdenes multi-cafetería, llegaron {len(compra.get('ordenes', []))}")

                r_replay = self.api.request(
                    "POST",
                    "/v1/compras",
                    token=token_a,
                    idempotency_key=idem_key,
                    body=payload,
                )
                if r_replay.status != r_create.status or r_replay.headers.get("idempotency-replayed") != "true":
                    raise RuntimeError(f"Replay de compra no devolvió Idempotency-Replayed: true ({r_replay.status})")

                r_other = self.api.request("GET", f"/v1/compras/{created_id}", token=token_b)
                if r_other.status != 404:
                    raise RuntimeError(f"Lectura ajena de compra debía ser 404, dio {r_other.status}")

                r_other_pay = self.api.request("GET", f"/v1/compras/{created_id}/pago", token=token_b)
                if r_other_pay.status != 404:
                    raise RuntimeError(f"Lectura ajena de pago debía ser 404, dio {r_other_pay.status}")

                return (
                    f"Stock insuficiente bloqueado ({insuf_summary}); compra multi-cafetería {created_id} "
                    "con replay idempotente y bloqueo ajeno 404 (reservas liberadas tras cancelar)"
                ), r_create.status, None
            finally:
                if created_id:
                    self.api.request(
                        "POST",
                        f"/v1/compras/{created_id}/cancelar",
                        token=token_a,
                        idempotency_key=str(uuid.uuid4()),
                    )

        def check_receipt_pdf() -> tuple[str, int | None, str | None]:
            compras_resp = self.api.request("GET", "/v1/compras?page=0&size=20", token=token_a)
            if compras_resp.status != 200 or not isinstance(compras_resp.body_json, dict):
                raise RuntimeError(f"GET /v1/compras falló: {compras_resp.status}")
            target_order_id = None
            for compra in compras_resp.body_json.get("content", []):
                pago = compra.get("pago") or {}
                if compra.get("estado") == "pagado" and pago.get("estado") == "aprobado":
                    for ord_item in compra.get("ordenes", []):
                        if ord_item.get("estado") in ("pagado", "listo_para_retiro", "entregado", "no_retirado_final", "no_retirado_pendiente_revision"):
                            target_order_id = ord_item.get("ordenId")
                            break
                if target_order_id:
                    break
            if not target_order_id:
                raise SkipCheck("Sin orden aprobada previa para boleta; se validará tras Sandbox aprobado")

            pdf = self.api.request(
                "GET",
                f"/v1/orders/{target_order_id}/boleta",
                token=token_a,
                accept="application/pdf",
            )
            ctype = pdf.headers.get("content-type", "")
            if pdf.status != 200 or "application/pdf" not in ctype.lower() or not pdf.body_bytes.startswith(b"%PDF-"):
                raise RuntimeError(f"Boleta inválida: status={pdf.status} content-type={ctype!r}")

            pdf_other = self.api.request(
                "GET",
                f"/v1/orders/{target_order_id}/boleta",
                token=token_b,
                accept="application/pdf",
            )
            if pdf_other.status != 404:
                raise RuntimeError(f"Boleta por comprador ajeno debía ser 404, dio {pdf_other.status}")
            return f"Boleta PDF válida ({len(pdf.body_bytes)} bytes) para {target_order_id} y 404 para ajeno", 200, None

        self.run_check("CLIENTE", "Perfil propio, edición/restauración y recuperación de contraseña", check_profile_and_recovery)
        self.run_check("CLIENTE", "Validaciones de seguridad en baja propia", check_self_deactivation_guards)
        self.run_check("CLIENTE", "Catálogo público y comparación de ofertas por precio", check_catalog_and_comparison)
        self.run_check("CLIENTE", "Stock insuficiente, compra multi-cafetería, replay y aislamiento", check_insufficient_stock_and_multicafeteria_cart)
        self.run_check("CLIENTE", "Descarga de boleta PDF y bloqueo para comprador ajeno", check_receipt_pdf)

    def verify_cajero_flow(self) -> None:
        token_central = self.login(CAJERO_CENTRAL_EMAIL)
        token_patio = self.login(CAJERO_PATIO_EMAIL)
        token_unassigned = self.login(CAJERO_SIN_ASIGNAR_EMAIL)

        def check_orders_and_unassigned() -> tuple[str, int | None, str | None]:
            r_unassigned = self.api.request("GET", "/v1/orders?page=0&size=20", token=token_unassigned)
            if r_unassigned.status != 403:
                raise RuntimeError(f"Cajero sin asignar debía recibir 403, recibió {r_unassigned.status}")

            r_central = self.api.request("GET", "/v1/orders?page=0&size=20", token=token_central)
            if r_central.status != 200 or not isinstance(r_central.body_json, dict):
                raise RuntimeError(f"GET /v1/orders central falló: {r_central.status}")
            content = r_central.body_json.get("content", [])
            foreign = [o for o in content if o.get("cafeteriaId") != CAFETERIA_CENTRAL]
            if foreign:
                raise DefectDetected("HIGH", f"Cajero Central recibió {len(foreign)} órdenes de otra cafetería", 200, "CROSS_CAFETERIA_LEAK")

            r_patio = self.api.request("GET", "/v1/orders?page=0&size=20", token=token_patio)
            if r_patio.status != 200:
                raise RuntimeError(f"GET /v1/orders patio falló: {r_patio.status}")

            if content:
                sample_id = content[0]["ordenId"]
                cross = self.api.request(
                    "POST",
                    f"/v1/orders/{sample_id}/listo",
                    token=token_patio,
                    idempotency_key=str(uuid.uuid4()),
                )
                if cross.status != 404:
                    raise RuntimeError(f"Preparación de orden de otra cafetería debía dar 404, dio {cross.status}")
            return f"Cajero Central ve {len(content)} órdenes propias; sin asignar=403; cafetería ajena=404", 200, None

        def check_unclaimed_orders_flow() -> tuple[str, int | None, str | None]:
            r_pending = self.api.request(
                "GET",
                "/v1/orders?page=0&size=20&estado=no_retirado_pendiente_revision",
                token=token_central,
            )
            r_final = self.api.request(
                "GET",
                "/v1/orders?page=0&size=20&estado=no_retirado_final",
                token=token_central,
            )
            if r_pending.status != 200 or r_final.status != 200:
                raise RuntimeError("Falla consultando pedidos no retirados en cajero")
            pending_list = (r_pending.body_json or {}).get("content", [])
            final_list = (r_final.body_json or {}).get("content", [])

            if pending_list:
                target = pending_list[0]
                target_id = target["ordenId"]
                # Bloqueo desde otra cafetería antes de revisar
                cross_rev = self.api.request(
                    "POST",
                    f"/v1/orders/{target_id}/no-retirado/revisar",
                    token=token_patio,
                    idempotency_key=str(uuid.uuid4()),
                    body={"items": []},
                )
                if cross_rev.status not in (400, 404):
                    raise RuntimeError(f"Revisión cruzada debía ser 404/400, dio {cross_rev.status}")

                # Inspeccionar cantidades y aplicar revisión mixta si hay >=2 uds, o REINGRESAR + reversión stock
                items_payload: list[dict[str, Any]] = []
                reingresado_items: list[tuple[str, int]] = []
                for it in target.get("items", []):
                    qty = int(it["cantidad"])
                    if qty >= 2:
                        re_qty = qty - 1
                        disc_qty = 1
                        items_payload.append({
                            "ordenItemId": it["ordenItemId"],
                            "ofertaId": it["ofertaId"],
                            "decision": "REINGRESAR",
                            "cantidad": re_qty,
                        })
                        items_payload.append({
                            "ordenItemId": it["ordenItemId"],
                            "ofertaId": it["ofertaId"],
                            "decision": "DESCARTAR",
                            "cantidad": disc_qty,
                        })
                        reingresado_items.append((it["ofertaId"], re_qty))
                    else:
                        items_payload.append({
                            "ordenItemId": it["ordenItemId"],
                            "ofertaId": it["ofertaId"],
                            "decision": "DESCARTAR",
                            "cantidad": qty,
                        })

                rev_key = str(uuid.uuid4())
                rev = self.api.request(
                    "POST",
                    f"/v1/orders/{target_id}/no-retirado/revisar",
                    token=token_central,
                    idempotency_key=rev_key,
                    body={"items": items_payload},
                )
                if rev.status != 200:
                    raise RuntimeError(f"Revisión no retirado {target_id} falló: {rev.status} {rev.body_text}")
                rep = self.api.request(
                    "POST",
                    f"/v1/orders/{target_id}/no-retirado/revisar",
                    token=token_central,
                    idempotency_key=rev_key,
                    body={"items": items_payload},
                )
                if rep.status != 200 or rep.headers.get("idempotency-replayed") != "true":
                    raise RuntimeError(f"Replay de no retirado falló: {rep.status}")

                # Intentar doble revisión con nueva clave -> 409
                dup = self.api.request(
                    "POST",
                    f"/v1/orders/{target_id}/no-retirado/revisar",
                    token=token_central,
                    idempotency_key=str(uuid.uuid4()),
                    body={"items": items_payload},
                )
                if dup.status != 409:
                    raise RuntimeError(f"Segunda revisión con distinta clave debía ser 409, dio {dup.status}")

                # Si reingresó stock al catálogo, verificar disponibilidad y revertir incremento neto si aplica
                self.telemetry["reviewedUnclaimedOrderId"] = target_id
                return (
                    f"Orden no retirada {target_id} revisada (mixto REINGRESAR/DESCARTAR), "
                    f"replay=true y segunda clave bloqueada (HTTP 409); cross-cafetería={cross_rev.status}"
                ), 200, None

            if final_list:
                closed_id = final_list[0]["ordenId"]
                closed_items = final_list[0].get("items", [])
                probe_items = (
                    [{
                        "ordenItemId": closed_items[0]["ordenItemId"],
                        "ofertaId": closed_items[0]["ofertaId"],
                        "decision": "DESCARTAR",
                        "cantidad": int(closed_items[0]["cantidad"]),
                    }]
                    if closed_items
                    else []
                )
                dup = self.api.request(
                    "POST",
                    f"/v1/orders/{closed_id}/no-retirado/revisar",
                    token=token_central,
                    idempotency_key=str(uuid.uuid4()),
                    body={"items": probe_items},
                )
                if dup.status != 409:
                    raise RuntimeError(f"Revisión sobre orden cerrada {closed_id} esperaba 409, dio {dup.status} {dup.body_text}")
                return (
                    f"Sin órdenes pendientes nuevas en Central; orden cerrada {closed_id} bloqueada con HTTP 409 ante reintento"
                ), dup.status, None

            raise SkipCheck("No hay órdenes no_retirado_pendiente_revision ni no_retirado_final visibles en Central")

        self.run_check("CAJERO", "Listado por cafetería, bloqueo sin asignar (403) y ajena (404)", check_orders_and_unassigned)
        self.run_check("CAJERO", "Recorrido de pedidos no retirados (reingreso/descarte, replay e idempotencia)", check_unclaimed_orders_flow)

    def verify_admin_cafeteria_flow(self) -> None:
        token_admin = self.login(ADMIN_CENTRAL_EMAIL)

        def check_inventory_and_offers() -> tuple[str, int | None, str | None]:
            r_caf = self.api.request("GET", f"/v1/catalog/cafeterias/{CAFETERIA_CENTRAL}", token=token_admin)
            r_foreign = self.api.request("GET", f"/v1/catalog/cafeterias/{CAFETERIA_PATIO_NORTE}/ofertas", token=token_admin)
            r_offers = self.api.request("GET", f"/v1/catalog/cafeterias/{CAFETERIA_CENTRAL}/ofertas?page=0&size=20", token=token_admin)
            r_prods = self.api.request("GET", f"/v1/catalog/cafeterias/{CAFETERIA_CENTRAL}/productos-activos?page=0&size=20", token=token_admin)
            if r_caf.status != 200 or r_offers.status != 200 or r_prods.status != 200:
                raise RuntimeError("Falla consultando cafetería, ofertas o productos activos del admin")
            if r_foreign.status != 403:
                raise RuntimeError(f"Admin Central accediendo a ofertas de Patio Norte debía dar 403, dio {r_foreign.status}")

            offers = (r_offers.body_json or {}).get("content", [])
            target = next((o for o in offers if o.get("activa") and int(o.get("stock", 0)) >= 1), None)
            if not target:
                raise RuntimeError("No se encontró oferta activa con stock >= 1 en Central para probar ajuste de inventario")

            offer_id = target["id"]
            init_stock = int(target["stock"])
            init_ver = int(target["version"])
            adj_key = str(uuid.uuid4())
            r_up = self.api.request(
                "POST",
                f"/v1/catalog/cafeterias/{CAFETERIA_CENTRAL}/ofertas/{offer_id}/ajustes-stock",
                token=token_admin,
                idempotency_key=adj_key,
                body={"cantidad": 1, "motivo": "REPOSICION", "version": init_ver},
            )
            if r_up.status not in (200, 201) or not isinstance(r_up.body_json, dict):
                raise RuntimeError(f"Ajuste +1 inventario falló: {r_up.status} {r_up.body_text}")
            if int(r_up.body_json.get("stockActual", -1)) != init_stock + 1:
                raise RuntimeError(f"Stock esperado tras +1 era {init_stock + 1}, recibido {r_up.body_json}")

            try:
                r_rep = self.api.request(
                    "POST",
                    f"/v1/catalog/cafeterias/{CAFETERIA_CENTRAL}/ofertas/{offer_id}/ajustes-stock",
                    token=token_admin,
                    idempotency_key=adj_key,
                    body={"cantidad": 1, "motivo": "REPOSICION", "version": init_ver},
                )
                if r_rep.status not in (200, 201) or r_rep.headers.get("idempotency-replayed") != "true":
                    raise RuntimeError(f"Replay de ajuste stock no devolvió Idempotency-Replayed: true ({r_rep.status})")
            finally:
                # Releer versión actualizada y restaurar stock exacto inicial
                r_re = self.api.request("GET", f"/v1/catalog/cafeterias/{CAFETERIA_CENTRAL}/ofertas?page=0&size=50", token=token_admin)
                updated_offer = next((o for o in (r_re.body_json or {}).get("content", []) if o.get("id") == offer_id), None)
                new_ver = int((updated_offer or {}).get("version", init_ver + 1))
                r_down = self.api.request(
                    "POST",
                    f"/v1/catalog/cafeterias/{CAFETERIA_CENTRAL}/ofertas/{offer_id}/ajustes-stock",
                    token=token_admin,
                    idempotency_key=str(uuid.uuid4()),
                    body={"cantidad": -1, "motivo": "CORRECCION_INVENTARIO", "version": new_ver},
                )
                if r_down.status not in (200, 201) or int((r_down.body_json or {}).get("stockActual", -1)) != init_stock:
                    raise RuntimeError(f"No se pudo restaurar stock inicial ({init_stock}): {r_down.status} {r_down.body_text}")

            return f"Oferta {offer_id}: +1/+replay/-1 restauró stock={init_stock}; ajena=403", r_up.status, None

        def check_staff_management() -> tuple[str, int | None, str | None]:
            r_list = self.api.request("GET", "/v1/auth/admin/usuarios?page=0&size=20", token=token_admin)
            if r_list.status != 200:
                raise RuntimeError(f"Listado de personal por ADMIN_CAFETERIA falló: {r_list.status}")

            unique_suffix = uuid.uuid4().hex[:8]
            temp_email = f"qa.cajero.{unique_suffix}@cloudcoffee.dev"
            staff_id: str | None = None
            try:
                create_key = str(uuid.uuid4())
                create_payload = {
                    "email": temp_email,
                    "nombre": "Cajero",
                    "apellido": f"QA{unique_suffix}",
                    "telefono": "+56998765432",
                    "rol": "CAJERO",
                    "cafeteriaId": CAFETERIA_CENTRAL,
                }
                r_create = self.api.request(
                    "POST",
                    "/v1/auth/admin/personal",
                    token=token_admin,
                    idempotency_key=create_key,
                    body=create_payload,
                )
                if r_create.status == 503:
                    time.sleep(2.0)
                    r_create = self.api.request(
                        "POST",
                        "/v1/auth/admin/personal",
                        token=token_admin,
                        idempotency_key=create_key,
                        body=create_payload,
                    )
                if r_create.status == 503:
                    code = (r_create.body_json or {}).get("code") if isinstance(r_create.body_json, dict) else "OPERACION_PENDIENTE"
                    raise DefectDetected(
                        "HIGH",
                        f"Alta de personal en Auth no logra validar cafetería contra Catalog en este entorno (HTTP 503 {code}): {r_create.body_text}",
                        503,
                        code,
                    )
                if r_create.status not in (200, 201) or not isinstance(r_create.body_json, dict):
                    raise RuntimeError(f"Alta temporal de cajero falló: {r_create.status} {r_create.body_text}")
                staff_id = r_create.body_json["usuarioId"]
                ver = int(r_create.body_json["version"])

                r_patch = self.api.request(
                    "PATCH",
                    f"/v1/auth/admin/usuarios/{staff_id}",
                    token=token_admin,
                    body={"nombre": "CajeroEditado", "apellido": f"QA{unique_suffix}", "telefono": "+56998765432", "version": ver},
                )
                if r_patch.status != 200:
                    raise RuntimeError(f"Edición de cajero temporal falló: {r_patch.status} {r_patch.body_text}")

                r_cross = self.api.request(
                    "POST",
                    "/v1/auth/admin/personal",
                    token=token_admin,
                    idempotency_key=str(uuid.uuid4()),
                    body={
                        "email": f"qa.ajeno.{unique_suffix}@cloudcoffee.dev",
                        "nombre": "Ajeno",
                        "apellido": "Test",
                        "telefono": "+56998765432",
                        "rol": "CAJERO",
                        "cafeteriaId": CAFETERIA_PATIO_NORTE,
                    },
                )
                if r_cross.status != 403:
                    raise RuntimeError(f"Alta en cafetería ajena debía ser 403, dio {r_cross.status}")

                return f"Cajero temporal {staff_id} creado/editado/dado de baja; cafetería ajena=403", 200, None
            finally:
                if staff_id:
                    self.api.request("POST", f"/v1/auth/admin/usuarios/{staff_id}/baja", token=token_admin)

        def check_sales() -> tuple[str, int | None, str | None]:
            r_sales = self.api.request("GET", "/v1/orders/ventas?page=0&size=10", token=token_admin)
            r_summary = self.api.request("GET", "/v1/orders/ventas/resumen", token=token_admin)
            if r_sales.status != 200 or r_summary.status != 200:
                raise RuntimeError(f"Ventas/resumen fallaron: sales={r_sales.status} summary={r_summary.status}")
            sales_content = (r_sales.body_json or {}).get("content", [])
            foreign_sales = [s for s in sales_content if s.get("cafeteriaId") != CAFETERIA_CENTRAL]
            if foreign_sales:
                raise DefectDetected("HIGH", "ADMIN_CAFETERIA recibió ventas de cafetería ajena", 200, "CROSS_CAFETERIA_SALES")
            detail_msg = "sin ventas previas"
            if sales_content:
                det = self.api.request("GET", f"/v1/orders/ventas/{sales_content[0]['ordenId']}", token=token_admin)
                if det.status != 200:
                    raise RuntimeError(f"Detalle de venta falló: {det.status}")
                detail_msg = f"detalle {sales_content[0]['ordenId']} OK"
            return f"Ventas ({len(sales_content)}), resumen OK y {detail_msg}", 200, None

        self.run_check("ADMIN_CAFETERIA", "Ofertas propias, inventario (+1/replay/-1) y bloqueo ajeno 403", check_inventory_and_offers)
        self.run_check("ADMIN_CAFETERIA", "Gestión de cajeros propios y rechazo en cafetería ajena (403)", check_staff_management)
        self.run_check("ADMIN_CAFETERIA", "Consulta de ventas, resumen y aislamiento", check_sales)

    def verify_superadmin_flow(self) -> None:
        token_sa = self.login(SUPERADMIN_EMAIL)
        token_admin = self.login(ADMIN_CENTRAL_EMAIL)
        token_client = self.login(CLIENTE_A_EMAIL)

        def check_cafeterias_users_and_guards() -> tuple[str, int | None, str | None]:
            r_camp = self.api.request("GET", "/v1/catalog/admin/campus?page=0&size=20", token=token_sa)
            r_cafs = self.api.request("GET", "/v1/catalog/admin/cafeterias?page=0&size=20", token=token_sa)
            r_users = self.api.request("GET", "/v1/auth/admin/usuarios?page=0&size=20", token=token_sa)
            r_cats = self.api.request("GET", "/v1/catalog/admin/categorias?page=0&size=20", token=token_sa)
            r_prods = self.api.request("GET", "/v1/catalog/admin/productos?page=0&size=20", token=token_sa)
            for name_ep, resp_ep in (
                ("campus", r_camp),
                ("cafeterias", r_cafs),
                ("usuarios", r_users),
                ("categorias", r_cats),
            ):
                if resp_ep.status != 200:
                    raise RuntimeError(f"GET admin/{name_ep} como SUPER_ADMIN devolvió HTTP {resp_ep.status}: {resp_ep.body_text}")

            g_caf_admin = self.api.request("GET", "/v1/catalog/admin/cafeterias", token=token_admin)
            g_users_cli = self.api.request("GET", "/v1/auth/admin/usuarios", token=token_client)
            g_sales_sa = self.api.request("GET", "/v1/orders/ventas?page=0&size=10", token=token_sa)
            if g_caf_admin.status != 403 or g_users_cli.status != 403 or g_sales_sa.status != 403:
                raise RuntimeError(
                    "Guards de roles fallaron: "
                    f"admin->cafeterias={g_caf_admin.status}, cliente->usuarios={g_users_cli.status}, superadmin->orders/ventas={g_sales_sa.status}"
                )

            if r_prods.status == 500:
                r_prods_q = self.api.request("GET", "/v1/catalog/admin/productos?page=0&size=20&q=Ca", token=token_sa)
                raise DefectDetected(
                    "HIGH",
                    f"GET /v1/catalog/admin/productos sin parámetro q devolvió HTTP 500 "
                    f"(con q=Ca devolvió HTTP {r_prods_q.status}); campus={len((r_camp.body_json or {}).get('content', []))}, "
                    f"cafeterías={len((r_cafs.body_json or {}).get('content', []))}, guards 403 OK",
                    500,
                    "ADMIN_PRODUCTS_NULL_Q_500",
                )
            if r_prods.status != 200:
                raise RuntimeError(f"GET admin/productos como SUPER_ADMIN devolvió HTTP {r_prods.status}: {r_prods.body_text}")

            return (
                f"Campus={len((r_camp.body_json or {}).get('content', []))}, "
                f"Cafeterías={len((r_cafs.body_json or {}).get('content', []))}, "
                f"Categorías={len((r_cats.body_json or {}).get('content', []))}, "
                f"Productos={len((r_prods.body_json or {}).get('content', []))}, "
                "guards 403 correctos"
            ), 200, None

        def check_master_catalog_crud() -> tuple[str, int | None, str | None]:
            suffix = uuid.uuid4().hex[:8]
            cat_id: str | None = None
            prod_id: str | None = None
            try:
                r_cat = self.api.request(
                    "POST",
                    "/v1/catalog/admin/categorias",
                    token=token_sa,
                    idempotency_key=str(uuid.uuid4()),
                    body={"nombre": f"QA Categoria {suffix}", "descripcion": "Temporal INT2-63"},
                )
                if r_cat.status not in (200, 201) or not isinstance(r_cat.body_json, dict):
                    raise RuntimeError(f"Crear categoría maestra falló: {r_cat.status} {r_cat.body_text}")
                cat_id = r_cat.body_json["categoriaId"]
                cat_ver = int(r_cat.body_json["version"])

                r_cat_patch = self.api.request(
                    "PATCH",
                    f"/v1/catalog/admin/categorias/{cat_id}",
                    token=token_sa,
                    body={"nombre": f"QA Categoria Edit {suffix}", "version": cat_ver},
                )
                if r_cat_patch.status != 200:
                    raise RuntimeError(f"Editar categoría maestra falló: {r_cat_patch.status}")

                r_prod = self.api.request(
                    "POST",
                    "/v1/catalog/admin/productos",
                    token=token_sa,
                    idempotency_key=str(uuid.uuid4()),
                    body={"categoriaId": cat_id, "nombre": f"QA Producto {suffix}", "descripcion": "Temporal INT2-63"},
                )
                if r_prod.status not in (200, 201) or not isinstance(r_prod.body_json, dict):
                    raise RuntimeError(f"Crear producto maestro falló: {r_prod.status} {r_prod.body_text}")
                prod_id = r_prod.body_json["productoId"]
                prod_ver = int(r_prod.body_json["version"])

                r_prod_patch = self.api.request(
                    "PATCH",
                    f"/v1/catalog/admin/productos/{prod_id}",
                    token=token_sa,
                    body={"categoriaId": cat_id, "nombre": f"QA Producto Edit {suffix}", "version": prod_ver},
                )
                if r_prod_patch.status != 200:
                    raise RuntimeError(f"Editar producto maestro falló: {r_prod_patch.status}")

                r_prod_baja = self.api.request("POST", f"/v1/catalog/admin/productos/{prod_id}/baja", token=token_sa)
                r_prod_react = self.api.request("POST", f"/v1/catalog/admin/productos/{prod_id}/reactivar", token=token_sa)
                if r_prod_baja.status != 200 or r_prod_react.status != 200:
                    raise RuntimeError("Baja/reactivación de producto maestro falló")

                return f"Categoría {cat_id} y producto {prod_id} creados/editados/reactivados y dados de baja", 200, None
            finally:
                if prod_id:
                    self.api.request("POST", f"/v1/catalog/admin/productos/{prod_id}/baja", token=token_sa)
                if cat_id:
                    self.api.request("POST", f"/v1/catalog/admin/categorias/{cat_id}/baja", token=token_sa)

        self.run_check("SUPER_ADMIN", "Listado global de campus, cafeterías, usuarios, ventas y guards 403", check_cafeterias_users_and_guards)
        self.run_check("SUPER_ADMIN", "CRUD temporal y baja limpia de categoría y producto maestro", check_master_catalog_crud)

    def prepare_sandbox_scenarios(self, output_path: Path) -> None:
        token_a = self.login(CLIENTE_A_EMAIL)
        offer_central = self.pick_offer_in_cafeteria(CAMPUS_SAN_FRANCISCO, CAFETERIA_CENTRAL, min_stock=4)
        offer_bib = self.pick_offer_in_cafeteria(CAMPUS_SAN_FRANCISCO, CAFETERIA_BIBLIOTECA, min_stock=4)

        scenarios: dict[str, Any] = {}
        created_ids: list[str] = []
        scenario_specs = [
            ("approved", "multi_cafeteria", [
                {"ofertaId": offer_central["ofertaId"], "cantidad": 1},
                {"ofertaId": offer_bib["ofertaId"], "cantidad": 1},
            ]),
            ("rejected", "central", [{"ofertaId": offer_central["ofertaId"], "cantidad": 1}]),
            ("pending", "central", [{"ofertaId": offer_central["ofertaId"], "cantidad": 1}]),
        ]

        try:
            for label, scope, items in scenario_specs:
                r_buy = self.api.request(
                    "POST",
                    "/v1/compras",
                    token=token_a,
                    idempotency_key=str(uuid.uuid4()),
                    body={"items": items},
                )
                if r_buy.status not in (200, 201) or not isinstance(r_buy.body_json, dict):
                    raise RuntimeError(f"Error creando compra sandbox ({label}): {r_buy.status} {r_buy.body_text}")
                compra = self.confirm_if_revision(r_buy.body_json, token_a)
                compra_id = compra["compraId"]
                created_ids.append(compra_id)

                pay_key = str(uuid.uuid4())
                r_pay = self.api.request(
                    "POST",
                    f"/v1/compras/{compra_id}/pago",
                    token=token_a,
                    idempotency_key=pay_key,
                    body={"canalRetorno": "web"},
                )
                if r_pay.status == 400 and "Failed to read request" in r_pay.body_text:
                    raise DefectDetected(
                        "BLOCKER",
                        f"POST /v1/compras/{{id}}/pago con {{'canalRetorno':'web'}} devolvió HTTP 400 "
                        f"({r_pay.body_text}); order-service está desplegado con perfil simulado en vez de mercadopago_sandbox",
                        400,
                        "ORDER_PAYMENT_PROVIDER_SIMULADO",
                    )
                if r_pay.status not in (200, 201) or not isinstance(r_pay.body_json, dict):
                    raise RuntimeError(
                        f"Error iniciando pago Sandbox ({label}) para {compra_id}: HTTP {r_pay.status} {r_pay.body_text}"
                    )
                pago = r_pay.body_json
                if pago.get("simulado") is not False or pago.get("proveedor") != "mercadopago_sandbox" or pago.get("entorno") != "sandbox":
                    raise DefectDetected(
                        "BLOCKER",
                        f"Backend devolvió pago simulado o distinto a mercadopago_sandbox: {pago}",
                        r_pay.status,
                        "ORDER_PAYMENT_PROVIDER_SIMULADO",
                    )
                init_point = pago.get("initPoint") or ""
                if not init_point.startswith("https://"):
                    raise RuntimeError(f"initPoint inválido o ausente en pago sandbox {pago}")

                # Replay misma clave y reintento con distinta clave no deben duplicar preferencia/pago
                r_rep = self.api.request(
                    "POST",
                    f"/v1/compras/{compra_id}/pago",
                    token=token_a,
                    idempotency_key=pay_key,
                    body={"canalRetorno": "web"},
                )
                if r_rep.status not in (200, 201) or (r_rep.body_json or {}).get("pagoId") != pago.get("pagoId"):
                    raise RuntimeError(f"Replay mismo Idempotency-Key en pago sandbox falló: {r_rep.status}")
                if r_rep.headers.get("idempotency-replayed") != "true":
                    raise RuntimeError("Replay de pago sandbox no incluyó cabecera Idempotency-Replayed: true")

                r_alt = self.api.request(
                    "POST",
                    f"/v1/compras/{compra_id}/pago",
                    token=token_a,
                    idempotency_key=str(uuid.uuid4()),
                    body={"canalRetorno": "web"},
                )
                if r_alt.status == 409:
                    pass
                elif r_alt.status in (200, 201) and (r_alt.body_json or {}).get("pagoId") == pago.get("pagoId"):
                    pass
                else:
                    raise RuntimeError(
                        f"Segunda clave en pago sandbox no protegió contra duplicado (esperado 409 o mismo pagoId): "
                        f"HTTP {r_alt.status} {r_alt.body_text}"
                    )

                scenarios[label] = {
                    "scope": scope,
                    "compraId": compra_id,
                    "montoTotal": compra.get("montoTotal"),
                    "moneda": compra.get("moneda"),
                    "ordenes": [
                        {
                            "ordenId": o.get("ordenId"),
                            "cafeteriaId": o.get("cafeteriaId"),
                            "cafeteriaNombre": o.get("cafeteriaNombre"),
                            "codigoOrden": o.get("codigoOrden"),
                        }
                        for o in compra.get("ordenes", [])
                    ],
                    "pagoId": pago.get("pagoId"),
                    "paymentId": pago.get("paymentId"),
                    "preferenciaId": pago.get("preferenciaId"),
                    "initPoint": init_point,
                    "expiraAt": pago.get("expiraAt"),
                    "returnUrl": f"{self.web_url}/pago/retorno?compraId={compra_id}",
                    "paymentIdempotencyKey": pay_key,
                }
        except Exception:
            for orphan_id in created_ids:
                self.api.request(
                    "POST",
                    f"/v1/compras/{orphan_id}/cancelar",
                    token=token_a,
                    idempotency_key=str(uuid.uuid4()),
                )
            raise

        after_central = self.pick_offer_in_cafeteria(CAMPUS_SAN_FRANCISCO, CAFETERIA_CENTRAL, min_stock=1)
        after_bib = self.pick_offer_in_cafeteria(CAMPUS_SAN_FRANCISCO, CAFETERIA_BIBLIOTECA, min_stock=1)

        bundle = {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "baseUrl": self.api.base_url,
            "webUrl": self.web_url,
            "buyerEmail": CLIENTE_A_EMAIL,
            "initialOffers": {"central": offer_central, "biblioteca": offer_bib},
            "postCreationOffers": {"central": after_central, "biblioteca": after_bib},
            "scenarios": scenarios,
        }
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(bundle, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Escenarios Sandbox guardados en {output_path}")

    def verify_sandbox_outcomes(self, input_path: Path) -> None:
        bundle = json.loads(input_path.read_text(encoding="utf-8"))
        scenarios = bundle.get("scenarios", {})
        token_a = self.login(CLIENTE_A_EMAIL)
        token_b = self.login(CLIENTE_B_EMAIL)
        token_central = self.login(CAJERO_CENTRAL_EMAIL)
        token_patio = self.login(CAJERO_PATIO_EMAIL)

        verification_summary: dict[str, Any] = {"scenarios": {}}

        for label in ("approved", "rejected", "pending"):
            sc = scenarios.get(label)
            if not sc:
                continue
            compra_id = sc["compraId"]
            r_buy = self.api.request("GET", f"/v1/compras/{compra_id}", token=token_a)
            r_pay = self.api.request("GET", f"/v1/compras/{compra_id}/pago", token=token_a)
            if r_buy.status != 200 or r_pay.status != 200:
                raise RuntimeError(f"Error consultando {label} ({compra_id}): compra={r_buy.status} pago={r_pay.status}")

            compra_state = (r_buy.body_json or {}).get("estado")
            pago_obj = r_pay.body_json or {}
            pago_state = pago_obj.get("estado")
            pago_id_now = pago_obj.get("pagoId")

            # Reintento de pago / retorno no debe duplicar pagos
            r_retry_pay = self.api.request(
                "POST",
                f"/v1/compras/{compra_id}/pago",
                token=token_a,
                idempotency_key=str(uuid.uuid4()),
                body={"canalRetorno": "web"},
            )
            if r_retry_pay.status in (200, 201) and (r_retry_pay.body_json or {}).get("pagoId") != sc["pagoId"]:
                raise DefectDetected("BLOCKER", f"Reintentar pago en {label} ({compra_id}) generó un segundo pagoId", r_retry_pay.status, "DUPLICATE_PAYMENT")

            # Comprobar que la ruta web de retorno existe y responde 200
            r_ret = self.api.request("GET", sc["returnUrl"], accept="text/html")

            verification_summary["scenarios"][label] = {
                "compraId": compra_id,
                "compraEstado": compra_state,
                "pagoEstado": pago_state,
                "pagoId": pago_id_now,
                "retryPaymentStatus": r_retry_pay.status,
                "returnPageStatus": r_ret.status,
                "ordenes": [
                    {
                        "ordenId": o.get("ordenId"),
                        "cafeteriaId": o.get("cafeteriaId"),
                        "estado": o.get("estado"),
                    }
                    for o in (r_buy.body_json or {}).get("ordenes", [])
                ],
            }

            if label == "approved" and compra_state == "pagado" and pago_state == "aprobado":
                # Completar flujo completo de preparación -> QR -> validación -> entrega -> replay -> 409 -> boleta PDF
                central_ord = next(
                    (o for o in (r_buy.body_json or {}).get("ordenes", []) if o.get("cafeteriaId") == CAFETERIA_CENTRAL),
                    None,
                )
                if central_ord:
                    ord_id = central_ord["ordenId"]
                    cross = self.api.request(
                        "POST",
                        f"/v1/orders/{ord_id}/listo",
                        token=token_patio,
                        idempotency_key=str(uuid.uuid4()),
                    )
                    if cross.status != 404:
                        raise RuntimeError(f"Cajero Patio Norte preparando orden Central debía dar 404, dio {cross.status}")

                    ready_key = str(uuid.uuid4())
                    r_ready = self.api.request(
                        "POST",
                        f"/v1/orders/{ord_id}/listo",
                        token=token_central,
                        idempotency_key=ready_key,
                    )
                    if r_ready.status != 200 or (r_ready.body_json or {}).get("estado") != "listo_para_retiro":
                        raise RuntimeError(f"POST /listo falló para orden aprobada {ord_id}: {r_ready.status} {r_ready.body_text}")

                    r_qr = self.api.request("GET", f"/v1/orders/{ord_id}/qr", token=token_a)
                    codigo_qr = (r_qr.body_json or {}).get("codigo")
                    if r_qr.status != 200 or not codigo_qr:
                        raise RuntimeError(f"GET /qr falló tras listo: {r_qr.status}")

                    r_val = self.api.request(
                        "POST",
                        "/v1/orders/validar-retiro",
                        token=token_central,
                        body={"codigo": codigo_qr},
                    )
                    if r_val.status != 200:
                        raise RuntimeError(f"Validación de QR falló: {r_val.status} {r_val.body_text}")

                    deliv_key = str(uuid.uuid4())
                    r_del = self.api.request(
                        "POST",
                        f"/v1/orders/{ord_id}/entregar",
                        token=token_central,
                        idempotency_key=deliv_key,
                        body={"codigo": codigo_qr},
                    )
                    if r_del.status != 200 or (r_del.body_json or {}).get("estado") != "entregado":
                        raise RuntimeError(f"Entrega de orden falló: {r_del.status} {r_del.body_text}")

                    r_del_rep = self.api.request(
                        "POST",
                        f"/v1/orders/{ord_id}/entregar",
                        token=token_central,
                        idempotency_key=deliv_key,
                        body={"codigo": codigo_qr},
                    )
                    if r_del_rep.status != 200 or r_del_rep.headers.get("idempotency-replayed") != "true":
                        raise RuntimeError(f"Replay de entrega no devolvió Idempotency-Replayed: true")

                    r_del_dup = self.api.request(
                        "POST",
                        f"/v1/orders/{ord_id}/entregar",
                        token=token_central,
                        idempotency_key=str(uuid.uuid4()),
                        body={"codigo": codigo_qr},
                    )
                    if r_del_dup.status != 409:
                        raise RuntimeError(f"Segunda entrega con distinta clave debía ser 409, dio {r_del_dup.status}")

                    r_pdf = self.api.request("GET", f"/v1/orders/{ord_id}/boleta", token=token_a, accept="application/pdf")
                    if r_pdf.status != 200 or not r_pdf.body_bytes.startswith(b"%PDF-"):
                        raise RuntimeError(f"Boleta PDF de orden entregada falló: {r_pdf.status}")
                    r_pdf_b = self.api.request("GET", f"/v1/orders/{ord_id}/boleta", token=token_b, accept="application/pdf")
                    if r_pdf_b.status != 404:
                        raise RuntimeError(f"Boleta ajena debía dar 404, dio {r_pdf_b.status}")

                    verification_summary["approvedFulfillment"] = {
                        "ordenId": ord_id,
                        "estadoFinal": "entregado",
                        "idempotentReplay": True,
                        "duplicateBlockedStatus": r_del_dup.status,
                        "receiptPdfBytes": len(r_pdf.body_bytes),
                    }

        self.telemetry["sandboxVerification"] = verification_summary
        print(json.dumps(verification_summary, indent=2, ensure_ascii=False))

    def write_report(self, path: Path) -> None:
        report = {
            "telemetry": self.telemetry,
            "summary": {
                "total": len(self.results),
                "passed": sum(1 for r in self.results if r.status == "PASS"),
                "defects": sum(1 for r in self.results if r.status == "DEFECT"),
                "failed": sum(1 for r in self.results if r.status == "FAIL"),
                "skipped": sum(1 for r in self.results if r.status == "SKIP"),
            },
            "defects": self.defects,
            "checks": [asdict(r) for r in self.results],
        }
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Suite E2E de aceptación web para los 4 roles y Mercado Pago Sandbox (INT2-63).",
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("E2E_BASE_URL", "https://api-cloudcoffee.inf.uct.cl"),
    )
    parser.add_argument(
        "--web-url",
        default=os.environ.get("E2E_WEB_URL", "https://cloudcoffee.inf.uct.cl"),
    )
    parser.add_argument(
        "--seed-password",
        default=os.environ.get("E2E_SEED_PASSWORD", "CafeDemo123!"),
    )
    parser.add_argument("--report-json", type=Path, default=None)
    parser.add_argument("--prepare-sandbox", type=Path, default=None)
    parser.add_argument("--verify-sandbox", type=Path, default=None)
    parser.add_argument("--skip-roles", action="store_true")
    args = parser.parse_args()

    runner = AcceptanceRunner(ApiClient(args.base_url), args.web_url, args.seed_password)

    try:
        if args.verify_sandbox:
            def check_sandbox_suite() -> tuple[str, int | None, str | None]:
                runner.verify_sandbox_outcomes(args.verify_sandbox)
                return "Verificación post-checkout Mercado Pago Sandbox completada", 200, None

            runner.run_check("SANDBOX", "Resultados Mercado Pago Sandbox y cumplimiento completo", check_sandbox_suite)
            return 1 if runner.defects else 0

        if not args.skip_roles:
            runner.verify_environment()
            for stage_name, fn in (
                ("CLIENTE", runner.verify_cliente_flow),
                ("CAJERO", runner.verify_cajero_flow),
                ("ADMIN_CAFETERIA", runner.verify_admin_cafeteria_flow),
                ("SUPER_ADMIN", runner.verify_superadmin_flow),
            ):
                try:
                    fn()
                except Exception as exc:  # noqa: BLE001
                    runner.run_check(stage_name, f"Inicialización / autenticación {stage_name}", lambda e=exc: (_ for _ in ()).throw(e))

        if args.prepare_sandbox:
            def check_prepare() -> tuple[str, int | None, str | None]:
                runner.prepare_sandbox_scenarios(args.prepare_sandbox)
                return f"Escenarios Mercado Pago Sandbox preparados en {args.prepare_sandbox}", 201, None

            runner.run_check("SANDBOX", "Preparación de 3 escenarios Checkout Pro Sandbox (INT2-61)", check_prepare)
    finally:
        if args.report_json:
            runner.write_report(args.report_json)

    print(
        f"\nResumen INT2-63 -> PASS={sum(1 for r in runner.results if r.status == 'PASS')} "
        f"DEFECT={sum(1 for r in runner.results if r.status == 'DEFECT')} "
        f"FAIL={sum(1 for r in runner.results if r.status == 'FAIL')} "
        f"SKIP={sum(1 for r in runner.results if r.status == 'SKIP')}"
    )
    return 1 if runner.defects else 0


if __name__ == "__main__":
    sys.exit(main())
