#!/usr/bin/env python3
import argparse
import contextlib
import json
import math
import os
import hmac
import hashlib
import base64
import ipaddress
import socket
from zoneinfo import ZoneInfo
import sys
from datetime import datetime, timedelta, timezone


PROTOCOL = "PYTHON_BRIDGE_TCP_SDK"


class LiveDispatchNotSent(RuntimeError):
    """Only raised before the mutating SDK call has been attempted."""


def sanitize_json_value(value):
    if value is None:
        return None
    if isinstance(value, dict):
        return {
            str(key): str(item) if key in {"order_id", "deal_id", "acc_id"} and item is not None else sanitize_json_value(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple, set)):
        return [sanitize_json_value(item) for item in value]
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if hasattr(value, "item"):
        try:
            return sanitize_json_value(value.item())
        except Exception:
            pass
    if value != value:
        return None
    return value


def emit(payload, code=0):
    print(json.dumps(sanitize_json_value(payload), default=str, allow_nan=False))
    raise SystemExit(code)


def read_payload():
    raw = sys.stdin.read()
    return json.loads(raw or "{}")


def import_sdk():
    try:
        import moomoo as sdk  # type: ignore
        return sdk
    except Exception:
        import futu as sdk  # type: ignore
        return sdk


def enum_value(sdk, enum_name, value, fallback=None):
    enum = getattr(sdk, enum_name, None)
    if enum is None:
        return fallback if fallback is not None else value
    for candidate in [value, str(value).upper(), str(value).lower(), str(value).title()]:
        attr = getattr(enum, candidate, None)
        if attr is not None:
            return attr
    return fallback if fallback is not None else value


def normalize_security_firm(value):
    normalized = str(value or "FUTUSECURITIES").strip().upper()
    aliases = {
        "MOOMOO": "FUTUSECURITIES",
        "FUTU": "FUTUSECURITIES",
        "FUTU_SECURITIES": "FUTUSECURITIES",
        "FUTUSECURITIES": "FUTUSECURITIES",
        "FUTUINC": "FUTUINC",
        "FUTUSG": "FUTUSG",
    }
    return aliases.get(normalized, "FUTUSECURITIES")


def ret_ok(sdk):
    return getattr(sdk, "RET_OK", 0)


def dataframe_records(data):
    if data is None:
        return []
    if hasattr(data, "to_dict"):
        return data.to_dict("records")
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        return [data]
    return []


def require_ret_ok(sdk, ret, data, action):
    if ret != ret_ok(sdk):
        raise RuntimeError(f"{action} failed: {data}")
    return dataframe_records(data)


def normalize_trade_env(value, fallback="SIMULATE"):
    normalized = str(value or fallback).strip().upper()
    if normalized in {"0", "REAL", "TRDENV_REAL"} or "REAL" in normalized:
        return "REAL"
    return "SIMULATE"


def normalize_account_id(value):
    raw = str(value or "").strip()
    parts = raw.split(":", 1)
    if len(parts) == 2 and parts[0].strip().upper() in {"REAL", "SIMULATE"}:
        raw = parts[1].strip()
    return int(raw) if raw.isdigit() else raw


def account_has_trade_env(row):
    return any(key in row and row.get(key) not in (None, "") for key in ["trd_env", "tradeEnv", "trdEnv"])


def normalize_account(row, payload, trade_env=None):
    resolved_trade_env = normalize_trade_env(
        trade_env or row.get("trd_env") or row.get("tradeEnv") or row.get("trdEnv"),
        payload.get("tradeEnv") or "SIMULATE",
    )
    account_id = str(row.get("acc_id") or row.get("accountId") or payload.get("accountId") or "")
    account_type = row.get("acc_type") or row.get("accountType") or "Paper / Live"
    return {
        "accountId": account_id,
        "accountType": account_type,
        "tradeEnv": resolved_trade_env,
        "market": payload.get("market") or "US",
        "displayName": (
            row.get("displayName")
            or row.get("acc_name")
            or f"{resolved_trade_env} · {account_id}"
        ),
    }


def build_quote_context(sdk, payload):
    return sdk.OpenQuoteContext(host=payload.get("host", "127.0.0.1"), port=int(payload.get("port", 11111)))


def build_trade_context(sdk, payload):
    trd_env = enum_value(
        sdk,
        "TrdEnv",
        "REAL" if str(payload.get("tradeEnv", "SIMULATE")).upper() == "REAL" else "SIMULATE",
    )
    market = enum_value(sdk, "TrdMarket", str(payload.get("market", "US")).upper())
    security_firm = enum_value(sdk, "SecurityFirm", normalize_security_firm(payload.get("securityFirm")))
    kwargs = {
        "filter_trdmarket": market,
        "host": payload.get("host", "127.0.0.1"),
        "port": int(payload.get("port", 11111)),
        "security_firm": security_firm,
    }
    ctx = sdk.OpenSecTradeContext(**kwargs)
    password = payload.get("tradingPasswordMd5")
    if password and hasattr(ctx, "unlock_trade"):
        try:
            ret, _message = ctx.unlock_trade(password_md5=password)
        except Exception:
            close_context(ctx)
            raise RuntimeError("Trading unlock failed.") from None
        if ret != ret_ok(sdk):
            close_context(ctx)
            raise RuntimeError("Trading unlock failed.")
    return ctx, trd_env


def close_context(ctx):
    try:
        ctx.close()
    except Exception:
        pass


def get_accounts(sdk, payload):
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        ret, data = ctx.get_acc_list()
        accounts = dataframe_records(data) if ret == ret_ok(sdk) else []
        normalized = []
        for row in accounts:
            if payload.get("includeTradeEnvVariants") and not account_has_trade_env(row):
                normalized.append(normalize_account(row, payload, "SIMULATE"))
                normalized.append(normalize_account(row, payload, "REAL"))
            else:
                normalized.append(normalize_account(row, payload))
        return {
            "accounts": normalized,
            "selectedAccountId": payload.get("accountId") or (normalized[0]["accountId"] if normalized else None),
            "accountsFound": len(normalized),
            "accountListResult": "OK" if ret == ret_ok(sdk) else str(data),
        }
    finally:
        close_context(ctx)


def get_funds(sdk, payload):
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        ret, data = ctx.accinfo_query(trd_env=trd_env, acc_id=normalize_account_id(payload.get("accountId")) or 0)
        records = require_ret_ok(sdk, ret, data, "accinfo_query")
        return {
            "funds": records[0] if records else {},
            "account": normalize_account({}, payload),
            "fundsLoaded": bool(records),
            "fundsResult": "OK" if ret == ret_ok(sdk) else str(data),
        }
    finally:
        close_context(ctx)


def get_positions(sdk, payload):
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        ret, data = ctx.position_list_query(trd_env=trd_env, acc_id=normalize_account_id(payload.get("accountId")) or 0)
        return {"positions": require_ret_ok(sdk, ret, data, "position_list_query")}
    finally:
        close_context(ctx)


def query_orders(sdk, payload, history=False):
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        acc_id = normalize_account_id(payload.get("accountId")) or 0
        if history and hasattr(ctx, "history_order_list_query"):
            start = (datetime.now() - timedelta(days=int(payload.get("historyDays") or 90))).strftime("%Y-%m-%d")
            end = datetime.now().strftime("%Y-%m-%d")
            ret, data = ctx.history_order_list_query(
                trd_env=trd_env,
                acc_id=acc_id,
                start=start,
                end=end,
            )
        else:
            ret, data = ctx.order_list_query(trd_env=trd_env, acc_id=acc_id)
        return {
            "orders": require_ret_ok(
                sdk,
                ret,
                data,
                "history_order_list_query" if history else "order_list_query",
            )
        }
    finally:
        close_context(ctx)


def get_quote(sdk, payload):
    ctx = build_quote_context(sdk, payload)
    code = payload.get("symbol")
    try:
        ret, data = ctx.get_market_snapshot([code])
        records = require_ret_ok(sdk, ret, data, "get_market_snapshot")
        return {"record": records[0] if records else {}}
    finally:
        close_context(ctx)


def get_history(sdk, payload):
    ctx = build_quote_context(sdk, payload)
    try:
        ret, data, _page_req_key = ctx.request_history_kline(
            payload.get("symbol"),
            ktype=enum_value(sdk, "KLType", payload.get("ktype", "K_DAY")),
            max_count=int(payload.get("maxCount") or 500),
        )
        return {"points": require_ret_ok(sdk, ret, data, "request_history_kline")}
    finally:
        close_context(ctx)


def map_order_type(sdk, value):
    normalized = str(value or "MARKET").upper()
    name = {"LIMIT": "NORMAL", "MARKET": "MARKET", "STOP": "STOP", "STOP_LIMIT": "STOP_LIMIT", "TRAILING_STOP": "TRAILING_STOP"}.get(normalized)
    if not name or not hasattr(getattr(sdk, "OrderType", None), name):
        raise RuntimeError("Requested order type is not supported by this SDK.")
    return getattr(sdk.OrderType, name)


def map_side(sdk, value):
    normalized = str(value or "BUY").upper()
    if normalized not in {"BUY", "SELL"}:
        raise ValueError("Invalid order side.")
    return enum_value(sdk, "TrdSide", normalized)


def place_order(sdk, payload):
    if str(payload.get("tradeEnv")).upper() == "REAL":
        verify_live_dispatch(payload, "place_order")
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        price = float(payload.get("limitPrice") or 0)
        qty = float(payload.get("quantity") or 0)
        if not math.isfinite(qty) or qty <= 0 or not math.isfinite(price):
            raise ValueError("Invalid order quantity/price.")
        if str(payload.get("tradeEnv")).upper() == "REAL":
            verify_live_account(sdk, ctx, payload)
        extras = {}
        if payload.get("orderType") in {"STOP", "STOP_LIMIT"}:
            stop = float(payload.get("stopPrice") or 0)
            if not math.isfinite(stop) or stop <= 0:
                raise ValueError("A positive stop trigger is required.")
            extras["aux_price"] = stop
        if payload.get("timeInForce"):
            tif = str(payload["timeInForce"]).upper()
            if tif not in {"DAY", "GTC"}:
                raise ValueError("Unsupported securities time-in-force.")
            extras["time_in_force"] = enum_value(sdk, "TimeInForce", tif)
        if str(payload.get("tradeEnv")).upper() == "REAL":
            verify_mutation_boundary(payload, "place_order")
        ret, data = ctx.place_order(
            price=price,
            qty=qty,
            code=payload.get("symbol"),
            trd_side=map_side(sdk, payload.get("side")),
            order_type=map_order_type(sdk, payload.get("orderType")),
            trd_env=trd_env,
            acc_id=normalize_account_id(payload.get("accountId")) or 0,
            remark=payload.get("clientOrderId") or "",
            **extras,
        )
        records = require_ret_ok(sdk, ret, data, "place_order")
        if records:
            return {"order": records[0]}

        order_lookup = query_orders(sdk, payload, history=False).get("orders", [])
        client_order_id = str(payload.get("clientOrderId") or "")
        symbol = str(payload.get("symbol") or "")
        matched = next(
            (
                row
                for row in order_lookup
                if (
                    client_order_id
                    and str(row.get("remark") or row.get("clientOrderId") or "") == client_order_id
                )

            ),
            None,
        )
        if matched:
            return {"order": matched}
        raise RuntimeError("place_order succeeded but returned no order payload.")
    finally:
        close_context(ctx)


def modify_order(sdk, payload, cancel=False):
    if str(payload.get("tradeEnv")).upper() == "REAL":
        verify_live_dispatch(payload, "cancel_order" if cancel else "modify_order")
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        if str(payload.get("tradeEnv")).upper() == "REAL":
            verify_live_account(sdk, ctx, payload)
        op = enum_value(sdk, "ModifyOrderOp", "CANCEL" if cancel else "NORMAL")
        if str(payload.get("tradeEnv")).upper() == "REAL":
            verify_mutation_boundary(payload, "cancel_order" if cancel else "modify_order")
        ret, data = ctx.modify_order(
            modify_order_op=op,
            order_id=payload.get("brokerOrderId"),
            qty=float(payload.get("quantity") or 0),
            price=float(payload.get("limitPrice") or 0),
            trd_env=trd_env,
            acc_id=normalize_account_id(payload.get("accountId")) or 0,
            **({"aux_price": float(payload["stopPrice"])} if payload.get("stopPrice") is not None else {}),
        )
        records = require_ret_ok(sdk, ret, data, "modify_order")
        return {"order": records[0] if records else {"order_id": payload.get("brokerOrderId")}}
    finally:
        close_context(ctx)


def get_executions(sdk, payload):
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        if not hasattr(ctx, "deal_list_query"):
            return {"fills": []}
        ret, data = ctx.deal_list_query(trd_env=trd_env, acc_id=normalize_account_id(payload.get("accountId")) or 0)
        records = dataframe_records(data) if ret == ret_ok(sdk) else []
        fills = []
        for row in records:
            fills.append({
                "executionId": row.get("deal_id") or row.get("executionId"),
                "brokerOrderId": row.get("order_id") or row.get("brokerOrderId"),
                "symbol": row.get("code") or payload.get("symbol") or "",
                "side": row.get("trd_side") or row.get("side"),
                "quantity": row.get("qty") or row.get("quantity"),
                "price": row.get("price"),
                "commission": row.get("commission") or 0,
                "filledAt": row.get("create_time") or row.get("filledAt"),
            })
        return {"fills": fills}
    finally:
        close_context(ctx)


def private_host(host):
    allowed = [ipaddress.ip_network(value) for value in ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10")]
    addresses = {item[4][0] for item in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)}
    if not addresses or any(not any(ipaddress.ip_address(address) in network for network in allowed) for address in addresses):
        raise RuntimeError("Live OpenD must be reached over a private network.")
    return sorted(addresses, key=lambda value: ":" in value)[0]


def verify_live_dispatch(payload, operation):
    key = os.getenv("QUANT_LIVE_DISPATCH_KEY", "")
    envelope = payload.get("liveAuthorization") or {}
    message = envelope.get("message", "")
    signature = envelope.get("signature", "")
    if os.getenv("LIVE_TRADING_ENABLED") != "true" or not key or not hmac.compare_digest(hmac.new(key.encode(), message.encode(), hashlib.sha256).hexdigest(), signature):
        raise RuntimeError("Live dispatch is disabled or unauthorized.")
    claims = json.loads(message)
    if claims.get("operation") != operation or not 0 <= claims.get("expiresAt", 0) - datetime.now(timezone.utc).timestamp() <= 60:
        raise LiveDispatchNotSent("Live dispatch authorization expired or mismatched.")
    for name, value in claims["request"].items():
        if payload.get(name) != value:
            raise RuntimeError("Live dispatch payload does not match authorization.")
    if str(payload.get("tradeEnv")).upper() != "REAL" or not payload.get("accountId"):
        raise RuntimeError("An explicit real account is required.")


def verify_mutation_boundary(payload, operation):
    # Context creation, unlock and account discovery can all block. Verify again
    # immediately before the SDK mutation, never renewing the signed deadline.
    verify_live_dispatch(payload, operation)
    requires_session = operation == "place_order" and (payload.get("side") == "BUY" or payload.get("orderType") == "MARKET")
    if requires_session:
        from session_calendar import is_market_open
        try:
            if not is_market_open(payload.get("market")):
                raise LiveDispatchNotSent("Exchange session is closed.")
        except LiveDispatchNotSent:
            raise
        except Exception as error:
            raise LiveDispatchNotSent("Exchange session cannot be verified.") from error
        deadline = payload.get("dispatchDeadlineMs")
        if isinstance(deadline, bool) or not isinstance(deadline, (int, float)) or not math.isfinite(deadline) or datetime.now(timezone.utc).timestamp() * 1000 >= deadline:
            raise LiveDispatchNotSent("Risk validation expired before SDK submission.")
    verify_live_dispatch(payload, operation)


def verify_live_account(sdk, ctx, payload):
    if not payload.get("accountId"):
        raise RuntimeError("Explicit live account selection is required.")
    ret, rows = ctx.get_acc_list()
    accounts = require_ret_ok(sdk, ret, rows, "get_acc_list")
    selected = next((row for row in accounts if str(row.get("acc_id")) == str(normalize_account_id(payload["accountId"]))), None)
    if selected is None or not account_has_trade_env(selected) or normalize_trade_env(selected.get("trd_env")) != "REAL":
        raise RuntimeError("Selected live account was not confirmed by OpenD.")
    permissions = [str(value).split(".")[-1].upper() for value in selected.get("trdmarket_auth", [])]
    if payload.get("market") not in permissions or str(selected.get("acc_status", "")).split(".")[-1] != "ACTIVE":
        raise RuntimeError("Live market permission/account status is not verified.")
    if not payload.get("tradingPasswordMd5"):
        raise RuntimeError("Trading unlock was not verified.")
    return selected, permissions


def app_symbol(code):
    parts = str(code).split(".", 1)
    return (parts[1] + ".SI") if len(parts) == 2 and parts[0] == "SG" else parts[-1]


def broker_timestamp(value, code):
    if not value:
        raise RuntimeError("Broker timestamp is unavailable.")
    moment = datetime.fromisoformat(str(value))
    if moment.tzinfo is None:
        market = str(code).split(".")[0]
        if market not in {"US", "SG"}:
            raise RuntimeError("Unsupported broker timestamp market.")
        moment = moment.replace(tzinfo=ZoneInfo("America/New_York" if market == "US" else "Asia/Singapore"))
    return moment.astimezone(timezone.utc).isoformat()


def live_snapshot(sdk, payload):
    payload = {**payload, "host": private_host(payload.get("host", "127.0.0.1")), "tradeEnv": "REAL"}
    ctx, trd_env = build_trade_context(sdk, payload)
    try:
        selected, permissions = verify_live_account(sdk, ctx, payload)
        currency = enum_value(sdk, "Currency", str(payload.get("currency") or "USD"))
        ret, rows = ctx.accinfo_query(trd_env=trd_env, acc_id=normalize_account_id(payload["accountId"]), currency=currency, refresh_cache=True)
        funds_rows = require_ret_ok(sdk, ret, rows, "accinfo_query")
        if not funds_rows:
            raise RuntimeError("Broker funds unavailable.")
        funds = funds_rows[0]
        ret, rows = ctx.position_list_query(trd_env=trd_env, acc_id=normalize_account_id(payload["accountId"]), refresh_cache=True, currency=currency)
        positions = require_ret_ok(sdk, ret, rows, "position_list_query")
        ret, rows = ctx.order_list_query(trd_env=trd_env, acc_id=normalize_account_id(payload["accountId"]), refresh_cache=True)
        orders = require_ret_ok(sdk, ret, rows, "order_list_query")
        # Read the recent history too, so reconnects can resolve previously unknown submissions.
        ret, rows = ctx.history_order_list_query(trd_env=trd_env, acc_id=normalize_account_id(payload["accountId"]), start=(datetime.now() - timedelta(days=90)).strftime("%Y-%m-%d"), end=datetime.now().strftime("%Y-%m-%d"))
        history = require_ret_ok(sdk, ret, rows, "history_order_list_query")
        ret, rows = ctx.deal_list_query(trd_env=trd_env, acc_id=normalize_account_id(payload["accountId"]), refresh_cache=True)
        deals = require_ret_ok(sdk, ret, rows, "deal_list_query")
        ret, rows = ctx.history_deal_list_query(trd_env=trd_env, acc_id=normalize_account_id(payload["accountId"]), start=(datetime.now() - timedelta(days=90)).strftime("%Y-%m-%d"), end=datetime.now().strftime("%Y-%m-%d"))
        # Stable deal IDs deduplicate overlaps between current and history queries.
        deals = list({str(row["deal_id"]): row for row in require_ret_ok(sdk, ret, rows, "history_deal_list_query") + deals}.values())
        for deal in deals:
            deal["create_time"] = broker_timestamp(deal.get("create_time"), deal.get("code"))
        fee_ids = list(dict.fromkeys(str(row["order_id"]) for row in orders + list(reversed(history)) if float(row.get("dealt_qty") or 0) > 0))[:400]
        fees = []
        fee_status = "NOT_APPLICABLE"
        if fee_ids:
            ret, rows = ctx.order_fee_query(order_id_list=fee_ids, trd_env=trd_env, acc_id=normalize_account_id(payload["accountId"]))
            fees = dataframe_records(rows) if ret == ret_ok(sdk) else []
            fee_status = "AVAILABLE" if ret == ret_ok(sdk) else "UNAVAILABLE"
        return {"snapshot": {"accountId": str(selected["acc_id"]), "currency": str(funds.get("currency", "")).split(".")[-1],
            "cash": funds.get("cash"), "buyingPower": funds.get("power"), "equity": funds.get("total_assets"),
            "authenticated": True, "environment": "REAL", "markets": permissions,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "positions": [{"symbol": app_symbol(row.get("code")), "quantity": row.get("qty"), "availableQuantity": row.get("can_sell_qty"), "marketValue": row.get("market_val"), "currency": str(row.get("currency", "")).split(".")[-1]} for row in positions],
            "orders": list({str(row["order_id"]): row for row in history + orders}.values()), "fills": deals, "fees": fees, "feeStatus": fee_status,
            "sdkOrderTypes": [name for name in ("NORMAL", "MARKET", "STOP", "STOP_LIMIT") if hasattr(sdk.OrderType, name)]}}
    finally:
        close_context(ctx)


def live_quote(sdk, payload):
    payload = {**payload, "host": private_host(payload.get("host", "127.0.0.1"))}
    row = get_quote(sdk, payload).get("record") or {}
    timestamp = row.get("update_time")
    if timestamp:
        moment = datetime.fromisoformat(str(timestamp))
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=ZoneInfo("America/New_York" if payload.get("market") == "US" else "Asia/Singapore"))
        timestamp = moment.astimezone(timezone.utc).isoformat()
    price = float(row.get("last_price") or 0)
    return {"quote": {"bid": row.get("bid_price"), "ask": row.get("ask_price"), "last": price,
        "timestamp": timestamp, "halted": row.get("suspension"), "tradable": row.get("suspension") is False,
        "lotSize": row.get("lot_size"), "tickSize": row.get("price_spread") or ((0.01 if price >= 1 else 0.0001) if payload.get("market") == "US" else None)}}


def test_connection(sdk, payload):
    quote_ctx = None
    try:
      quote_ctx = build_quote_context(sdk, payload)
      accounts = get_accounts(sdk, payload)
      funds = get_funds(sdk, payload)
      return {
          "connected": True,
          "opendReachable": True,
          "gatewayRunning": True,
          "loggedIn": True,
          "fundsLoaded": bool(funds.get("funds") is not None),
          "accountLoaded": bool(accounts.get("accounts")),
          "accountsFound": accounts.get("accountsFound", 0),
          "accountListResult": accounts.get("accountListResult", "OK"),
          "paperMode": str(payload.get("tradeEnv", "SIMULATE")).upper() != "REAL",
          "marketDataAvailable": True,
          "orderPermission": True,
          "selectedAccount": accounts.get("selectedAccountId"),
      }
    finally:
      if quote_ctx:
          close_context(quote_ctx)


def run(command, payload):
    sdk = import_sdk()
    if command == "test_connection":
        return test_connection(sdk, payload)
    if command == "get_accounts":
        return get_accounts(sdk, payload)
    if command == "get_funds":
        return get_funds(sdk, payload)
    if command == "get_positions":
        return get_positions(sdk, payload)
    if command == "get_open_orders":
        return query_orders(sdk, payload, history=False)
    if command == "get_orders":
        return query_orders(sdk, payload, history=True)
    if command == "get_quote":
        return get_quote(sdk, payload)
    if command == "get_history":
        return get_history(sdk, payload)
    if command == "live_snapshot":
        return live_snapshot(sdk, payload)
    if command == "live_quote":
        return live_quote(sdk, payload)
    if str(payload.get("tradeEnv")).upper() == "REAL" and command in {"place_order", "cancel_order", "modify_order"}:
        payload["host"] = private_host(payload.get("host", "127.0.0.1"))
    if command == "place_order":
        return place_order(sdk, payload)
    if command == "cancel_order":
        return modify_order(sdk, payload, cancel=True)
    if command == "modify_order":
        return modify_order(sdk, payload, cancel=False)
    if command == "get_order_status":
        open_orders = query_orders(sdk, payload, history=False).get("orders", [])
        orders = open_orders + query_orders(sdk, payload, history=True).get("orders", [])
        order_id = str(payload.get("brokerOrderId") or "")
        client_order_id = str(payload.get("clientOrderId") or "")
        matched = next(
            (
                order
                for order in orders
                if (order_id and str(order.get("order_id")) == order_id)
                or (
                    client_order_id
                    and str(order.get("remark") or order.get("clientOrderId") or "") == client_order_id
                )
            ),
            None,
        )
        return {"order": matched or {}}
    if command == "get_executions":
        return get_executions(sdk, payload)
    raise ValueError(f"Unsupported command: {command}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--command", required=True)
    args = parser.parse_args()
    payload = read_payload()
    try:
        with contextlib.redirect_stdout(sys.stderr):
            result = run(args.command, payload)
        emit({"ok": True, "protocolUsed": PROTOCOL, **result})
    except Exception as error:
        message = str(error)
        for name in ("tradingPasswordMd5", "websocketKey", "password"):
            if payload.get(name):
                message = message.replace(str(payload[name]), "[REDACTED]")
        emit({"ok": False, "protocolUsed": PROTOCOL, "error": message, "liveDispatchNotSent": isinstance(error, LiveDispatchNotSent)}, code=1)


if __name__ == "__main__":
    main()
