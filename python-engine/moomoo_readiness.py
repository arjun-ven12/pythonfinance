"""Read-only OpenD evidence probe. Cannot place/cancel/modify any order.
Input: nonsecret connection/account/currency/symbol JSON on stdin.
Unlock MD5 is read exclusively from MOOMOO_TRADING_PASSWORD_MD5.
"""
import contextlib
import io
import json
import os
import sys
from datetime import datetime, timezone
import moomoo_broker_bridge as bridge


def probe(config):
    symbols = config.pop('symbols', [])
    if not symbols or len(symbols) > 10:
        raise ValueError('Supply 1 to 10 market-prefixed symbols for the read-only probe.')
    config['tradingPasswordMd5'] = os.environ.get('MOOMOO_TRADING_PASSWORD_MD5', '')
    config['tradeEnv'] = 'REAL'
    sdk = bridge.import_sdk()
    snapshot = bridge.live_snapshot(sdk, config)['snapshot']
    quotes = {symbol: bridge.live_quote(sdk, {**config, 'symbol': symbol})['quote'] for symbol in symbols}
    return {'kind': 'READ_ONLY_BROKER_PROBE', 'realBrokerVerified': False,
            'observedAt': datetime.now(timezone.utc).isoformat(), 'snapshot': snapshot, 'quotes': quotes,
            'limitations': ['Read-only connectivity does not verify order submission, native protection, partial fills, cancellation or recovery.']}


if __name__ == '__main__':
    try:
        config = json.load(sys.stdin)
        # SDK diagnostics must not leak credential material into probe output.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            result = probe(config)
        print(json.dumps(bridge.sanitize_json_value(result), default=str, allow_nan=False))
    except Exception:
        print(json.dumps({'status': 'BLOCKED', 'error': 'Read-only OpenD acceptance probe failed; verify private connectivity, login, unlock and account permissions.'}))
        sys.exit(1)
