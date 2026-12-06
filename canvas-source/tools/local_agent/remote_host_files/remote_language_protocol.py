"""Cancellable framed requests shared by the SSH owner and remote providers."""
import time
from ..transport import _Pending, TransportError, TransportClosedError, TransportTimeoutError


def request(rpc, method, params, timeout, cancel=None):
    deadline = time.monotonic() + timeout
    if timeout <= 0:
        raise TransportTimeoutError('Language request timed out')
    if cancel and cancel.is_set():
        raise TransportClosedError('Language request cancelled')
    waiter = _Pending()
    with rpc._lock:
        if rpc._terminal is not None:
            raise rpc._terminal
        identity = rpc._next_id
        rpc._next_id += 1
        rpc._pending[identity] = waiter
    sent = False
    try:
        rpc._write({'id': identity, 'method': method, 'params': params}, pending_id=identity)
        sent = True
        while not waiter.ready.is_set():
            if cancel and cancel.is_set():
                raise TransportClosedError('Language request cancelled')
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TransportTimeoutError('Language request timed out')
            waiter.ready.wait(min(.05, remaining))
        if cancel and cancel.is_set():
            raise TransportClosedError('Language request cancelled')
        if waiter.error is not None:
            raise waiter.error
        return waiter.result
    finally:
        with rpc._lock:
            abandoned = rpc._pending.pop(identity, None) is not None
        if sent and abandoned:
            try:
                rpc.notify('$/cancelRequest', {'id': identity})
            except TransportError:
                pass
