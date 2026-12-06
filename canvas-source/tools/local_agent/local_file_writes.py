"""Small, service-lifetime receipts for the existing local file writers."""
import hashlib
import json
import re
import secrets
import threading


RECEIPT_LIMIT = 4096


class WriteReceiptError(ValueError):
    def __init__(self, code, status=409, receipt=None):
        super().__init__(code)
        self.status = status
        self.receipt = receipt


def client_identity(value):
    keys = ('client_id', 'page_id', 'view_id')
    if (type(value) is not dict or set(value) != set(keys) or
            any(not isinstance(value[key], str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}', value[key]) for key in keys)):
        raise WriteReceiptError('invalid_write_client', 400)
    return tuple(value[key] for key in keys)


def request_identity(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}', value):
        raise WriteReceiptError('invalid_write_request_id', 400)
    return value


class LocalFileWrites:
    def __init__(self, *, limit=RECEIPT_LIMIT):
        self.nonce = secrets.token_hex(16)
        self.generation = 1
        self.drained = 0
        self.limit = limit
        self.lock = threading.RLock()
        self.records = {}
        self.previous = {}
        self.closed = False

    @property
    def epoch(self):
        return self.nonce + ':' + str(self.generation)

    def _generation(self, epoch):
        if not isinstance(epoch, str) or not re.fullmatch(self.nonce + r':[1-9][0-9]{0,15}', epoch):
            return None
        number = int(epoch.split(':')[1])
        return number if number <= min(self.generation, 9007199254740991) else None

    def _advance(self):
        # A full generation is sealed immediately, including while its last
        # writer is queued/running. Only actual worker-finally settlement permits
        # rollover; removing receipt detail never makes its old epoch writable.
        if not self.closed and len(self.records) >= self.limit and all(row['receipt']['settled'] for row in self.records.values()):
            self.previous, self.records = self.records, {}
            self.drained = self.generation
            self.generation += 1

    def status(self):
        with self.lock:
            self._advance()
            return {'epoch': self.epoch, 'admission': 'closing' if self.closed else
                    'draining' if len(self.records) >= self.limit else 'open'}

    def _records(self, generation):
        return self.records if generation == self.generation else self.previous if generation == self.generation - 1 else None

    def admit(self, owner, metadata, route, data):
        if type(metadata) is not dict or set(metadata) != {'id', 'epoch', 'client_scope'}:
            raise WriteReceiptError('invalid_write_request', 400)
        identity = request_identity(metadata['id'])
        client = client_identity(metadata['client_scope'])
        if 'client_scope' in data and client_identity(data['client_scope']) != client:
            raise WriteReceiptError('write_client_mismatch', 400)
        content, revision = data.get('content'), data.get('revision')
        if not isinstance(content, str) or not isinstance(revision, str) or not 0 < len(revision) <= 256:
            raise WriteReceiptError('invalid_write_payload', 400)
        try:
            content_hash = hashlib.sha256(content.encode('utf-8')).hexdigest()
            fingerprint = hashlib.sha256(json.dumps([route, client, data], ensure_ascii=False,
                sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()
        except (UnicodeError, ValueError, TypeError):
            raise WriteReceiptError('invalid_write_payload', 400) from None
        with self.lock:
            generation = self._generation(metadata['epoch'])
            records = self._records(generation) if generation is not None else None
            if records is None:
                raise WriteReceiptError('write_epoch_changed')
            key = (owner, identity)
            row = records.get(key)
            if row is not None:
                if row['fingerprint'] != fingerprint:
                    raise WriteReceiptError('write_request_changed')
                return row, False
            reason = ('epoch_closed' if generation < self.generation else 'service_closing' if self.closed else
                      'receipt_limit' if len(self.records) >= self.limit else None)
            if reason:
                # This complete generation has no such ID and can never admit
                # it later. Never issue this proof for compacted/missing history.
                receipt = {'request_id': identity, 'write_epoch': metadata['epoch'],
                    'client_scope': dict(zip(('client_id', 'page_id', 'view_id'), client)),
                    'request_route': route, 'source_revision': revision, 'submitted_content_sha256': content_hash,
                    'accepted': False, 'settled': True, 'applied': False, 'state': 'not_accepted', 'reason': reason}
                self._advance()
                raise WriteReceiptError('write_' + reason, 503, receipt)
            row = {'client': client, 'fingerprint': fingerprint, 'started': False,
                   'receipt': {'request_id': identity, 'write_epoch': self.epoch, 'accepted': True,
                       'settled': False, 'applied': None, 'state': 'pending',
                       'source_revision': revision, 'submitted_content_sha256': content_hash}}
            records[key] = row
            return row, True

    def present(self, row):
        with self.lock:
            return dict(row['receipt'])

    def execute(self, row, function, args, content):
        with self.lock:
            row['started'] = True
        result = None
        try:
            result = function(*args)
            return result
        finally:
            # This runs only after the writer's own finally/context exits. An
            # HTTP task ending is not evidence that this thread has ended.
            receipt = {'settled': True, 'applied': None, 'state': 'unknown'}
            if (type(result) is dict and result.get('applied') is True and
                    type(result.get('scope_current')) is bool and result.get('content') == content and
                    isinstance(result.get('revision'), str) and 0 < len(result['revision']) <= 256):
                receipt.update(applied=True, state='saved', result_revision=result['revision'],
                               scope_current=result['scope_current'])
            with self.lock:
                row['receipt'].update(receipt)

    def scheduling_failed(self, row):
        # Only used for a proven failure to submit, never Task.cancelled().
        with self.lock:
            if not row['started'] and not row['receipt']['settled']:
                row['receipt'].update(settled=True, applied=None, state='unknown')

    def outcome(self, owner, epoch, identity, client):
        identity, client = request_identity(identity), client_identity(client)
        with self.lock:
            generation = self._generation(epoch)
            records = self._records(generation) if generation is not None else None
            row = records.get((owner, identity)) if records is not None else None
            if row is None or row['client'] != client:
                raise WriteReceiptError('write_receipt_unavailable', 404)
            return dict(row['receipt'])

    def query(self, owner, epoch, identity, client):
        request_identity(identity)
        client_identity(client)
        with self.lock:
            self._advance()
            try:
                return {'write_receipt': self.outcome(owner, epoch, identity, client)}
            except WriteReceiptError:
                generation = self._generation(epoch)
                if generation is None or generation > self.drained:
                    raise
                # Uniform epoch-level proof, not evidence that this owner's ID
                # existed. It contains no content, authority or per-ID outcome.
                return {'write_receipt': None, 'epoch_status': {'write_epoch': epoch,
                    'current_write_epoch': self.epoch, 'state': 'drained', 'settled': True}}

    def busy_tasks(self):
        with self.lock:
            return [{'id': row['receipt']['write_epoch'] + ':' + row['receipt']['request_id'], 'type': 'local-file-write',
                     'label': '正在保存本地文件'} for row in self.records.values() if not row['receipt']['settled']]

    def stop(self):
        with self.lock:
            self.closed = True
