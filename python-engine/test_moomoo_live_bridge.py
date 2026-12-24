"""SDK contract/failure tests. No network and no real brokerage acceptance."""
import hashlib
import hmac
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import moomoo_broker_bridge as bridge


def sdk_context():
    ctx = Mock()
    ctx.unlock_trade.return_value = (0, '')
    ctx.get_acc_list.return_value = (0, [{'acc_id': 42, 'trd_env': 'REAL', 'acc_status': 'ACTIVE', 'trdmarket_auth': ['US']}])
    sdk = SimpleNamespace(RET_OK=0, OpenSecTradeContext=Mock(return_value=ctx),
        TrdEnv=SimpleNamespace(REAL='REAL', SIMULATE='SIMULATE'), TrdMarket=SimpleNamespace(US='US'),
        SecurityFirm=SimpleNamespace(FUTUSECURITIES='FUTUSECURITIES'),
        OrderType=SimpleNamespace(NORMAL='NORMAL', MARKET='MARKET', STOP='STOP', STOP_LIMIT='STOP_LIMIT'),
        TrdSide=SimpleNamespace(BUY='BUY', SELL='SELL'), TimeInForce=SimpleNamespace(DAY='DAY', GTC='GTC'))
    return sdk, ctx


def payload():
    return dict(accountId='42', tradeEnv='REAL', market='US', tradingPasswordMd5='a'*32,
                symbol='US.TEST', quantity=2, side='SELL', orderType='STOP', stopPrice=95, timeInForce='GTC')


def permit(monkeypatch, p, operation='place_order'):
    monkeypatch.setenv('LIVE_TRADING_ENABLED', 'true')
    monkeypatch.setenv('QUANT_LIVE_DISPATCH_KEY', 'ephemeral-test-key')
    message = json.dumps({'operation': operation, 'expiresAt': datetime.now(timezone.utc).timestamp()+30, 'request': dict(p)})
    p['liveAuthorization'] = {'message': message, 'signature': hmac.new(b'ephemeral-test-key', message.encode(), hashlib.sha256).hexdigest()}


def test_unlock_uses_named_md5_and_fails_closed():
    sdk, ctx = sdk_context()
    bridge.build_trade_context(sdk, payload())
    ctx.unlock_trade.assert_called_once_with(password_md5='a'*32)
    ctx.unlock_trade.return_value = (-1, 'sensitive SDK error')
    with pytest.raises(RuntimeError, match='^Trading unlock failed.$'):
        bridge.build_trade_context(sdk, payload())
    ctx.close.assert_called_once()


@pytest.mark.parametrize('field,value', [('trd_env','SIMULATE'),('acc_id',99),('acc_status','DISABLED'),('trdmarket_auth',['SG'])])
def test_exact_account_environment_and_permissions(field, value):
    sdk, ctx = sdk_context()
    ctx.get_acc_list.return_value[1][0][field] = value
    with pytest.raises(RuntimeError):
        bridge.verify_live_account(sdk, ctx, payload())


def test_live_cli_refuses_without_server_permit(monkeypatch):
    monkeypatch.delenv('QUANT_LIVE_DISPATCH_KEY', raising=False)
    sdk, ctx = sdk_context()
    with pytest.raises(RuntimeError, match='unauthorized'):
        bridge.place_order(sdk, payload())
    ctx.place_order.assert_not_called()


def test_stop_aux_price_and_time_in_force_sdk_contract(monkeypatch):
    sdk, ctx = sdk_context()
    p = payload()
    permit(monkeypatch, p)
    ctx.place_order.return_value = (0, [{'order_id': '9007199254740993123'}])
    result = bridge.place_order(sdk, p)
    assert result['order']['order_id'] == '9007199254740993123'
    assert ctx.place_order.call_args.kwargs['aux_price'] == 95
    assert ctx.place_order.call_args.kwargs['time_in_force'] == 'GTC'
    assert ctx.place_order.call_args.kwargs['acc_id'] == 42
    ctx.close.assert_called_once()


@pytest.mark.parametrize('change', [{'quantity': 3}, {'accountId':'43'}, {'symbol':'US.OTHER'}])
def test_signed_dispatch_is_bound_to_request(monkeypatch, change):
    p = payload()
    permit(monkeypatch, p)
    p.update(change)
    with pytest.raises(RuntimeError, match='does not match'):
        bridge.verify_live_dispatch(p, 'place_order')


def test_securities_ioc_is_not_assumed(monkeypatch):
    sdk, ctx = sdk_context()
    p = {**payload(), 'timeInForce': 'IOC'}
    permit(monkeypatch, p)
    with pytest.raises(ValueError, match='time-in-force'):
        bridge.place_order(sdk, p)
    ctx.place_order.assert_not_called()


def test_order_ids_do_not_lose_precision_and_times_use_exchange_zone():
    assert bridge.sanitize_json_value({'order_id':9007199254740993123})['order_id'] == '9007199254740993123'
    assert bridge.broker_timestamp('2026-11-03 09:30:00', 'US.TEST') == '2026-11-03T14:30:00+00:00'
    assert bridge.broker_timestamp('2026-11-03 09:00:00', 'SG.D05') == '2026-11-03T01:00:00+00:00'


def test_public_opend_address_refused(monkeypatch):
    monkeypatch.setattr(bridge.socket, 'getaddrinfo', lambda *a, **kw: [(None,None,None,None,('8.8.8.8',0))])
    with pytest.raises(RuntimeError, match='private network'):
        bridge.private_host('public.invalid')


def test_live_snapshot_reads_history_fees_and_normalizes_exchange_timestamps(monkeypatch):
    sdk, ctx = sdk_context()
    monkeypatch.setattr(bridge, 'private_host', lambda host: '127.0.0.1')
    ctx.accinfo_query.return_value = (0, [{'currency':'USD','cash':9799,'power':9799,'total_assets':9999}])
    ctx.position_list_query.return_value = (0, [{'code':'US.TEST','qty':2,'can_sell_qty':2,'market_val':200,'currency':'USD'}])
    ctx.order_list_query.return_value = (0, [{'order_id':'9007199254740993123','dealt_qty':2}])
    ctx.history_order_list_query.return_value = (0, [{'order_id':'9007199254740993123','dealt_qty':1}])
    deal = {'deal_id':'deal-1','order_id':'9007199254740993123','qty':2,'price':100,'code':'US.TEST','create_time':'2026-11-03 09:30:00'}
    ctx.deal_list_query.return_value = (0, [dict(deal)])
    ctx.history_deal_list_query.return_value = (0, [dict(deal)])
    ctx.order_fee_query.return_value = (0, [{'order_id':'9007199254740993123','fee_amount':1}])
    snapshot = bridge.live_snapshot(sdk, {**payload(), 'currency':'USD'})['snapshot']
    assert snapshot['accountId'] == '42'
    assert snapshot['feeStatus'] == 'AVAILABLE'
    assert len(snapshot['orders']) == 1
    assert snapshot['orders'][0]['dealt_qty'] == 2
    assert len(snapshot['fills']) == 1
    assert snapshot['fills'][0]['create_time'] == '2026-11-03T14:30:00+00:00'
    assert ctx.accinfo_query.call_args.kwargs['refresh_cache'] is True
    assert ctx.order_fee_query.call_args.kwargs['order_id_list'] == ['9007199254740993123']
    ctx.close.assert_called_once()


@pytest.mark.parametrize('operation', ['place_order', 'cancel_order', 'modify_order'])
def test_signed_dispatch_expiring_during_unlock_never_reaches_sdk(monkeypatch, operation):
    sdk, ctx = sdk_context()
    p = payload()
    permit(monkeypatch, p, operation)
    real_datetime = datetime

    class ExpiredClock:
        @staticmethod
        def now(tz=None):
            from datetime import timedelta
            return real_datetime.now(tz) + timedelta(seconds=61)

    ctx.unlock_trade.side_effect = lambda **kwargs: (monkeypatch.setattr(bridge, 'datetime', ExpiredClock) or (0, ''))
    with pytest.raises(bridge.LiveDispatchNotSent, match='expired'):
        if operation == 'place_order':
            bridge.place_order(sdk, p)
        else:
            sdk.ModifyOrderOp = SimpleNamespace(CANCEL='CANCEL', NORMAL='NORMAL')
            bridge.modify_order(sdk, p, cancel=operation == 'cancel_order')
    ctx.place_order.assert_not_called()
    ctx.modify_order.assert_not_called()
    ctx.close.assert_called_once()


@pytest.mark.parametrize('invalid', ['closed', 'missing_deadline', 'expired_deadline', 'calendar_unavailable'])
def test_market_exit_final_boundary_fails_closed(monkeypatch, invalid):
    import session_calendar
    sdk, ctx = sdk_context()
    p = payload()
    p.update(orderType='MARKET', timeInForce='DAY', dispatchDeadlineMs=datetime.now(timezone.utc).timestamp()*1000 + 5000)
    if invalid == 'missing_deadline':
        del p['dispatchDeadlineMs']
    if invalid == 'expired_deadline':
        p['dispatchDeadlineMs'] -= 6000
    if invalid == 'calendar_unavailable':
        monkeypatch.setattr(session_calendar, 'is_market_open', Mock(side_effect=RuntimeError('calendar unavailable')))
    else:
        monkeypatch.setattr(session_calendar, 'is_market_open', lambda market: invalid != 'closed')
    permit(monkeypatch, p)
    with pytest.raises(bridge.LiveDispatchNotSent):
        bridge.place_order(sdk, p)
    ctx.place_order.assert_not_called()


def test_market_exit_deadline_bound_to_signature_and_sdk_boundary(monkeypatch):
    import session_calendar
    monkeypatch.setattr(session_calendar, 'is_market_open', lambda market: True)
    sdk, ctx = sdk_context()
    p = payload()
    p.update(orderType='MARKET', dispatchDeadlineMs=datetime.now(timezone.utc).timestamp()*1000 + 5000)
    permit(monkeypatch, p)
    ctx.place_order.return_value = (0, [{'order_id': 'exit-1'}])
    assert bridge.place_order(sdk, p)['order']['order_id'] == 'exit-1'
    p['dispatchDeadlineMs'] += 10000
    with pytest.raises(RuntimeError, match='does not match'):
        bridge.place_order(sdk, p)
    assert ctx.place_order.call_count == 1
