"""Content-free proof that a prior local write runtime finished its drain."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from tools.maintenance import atomic_json


def runtime_identity(value):
    return isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,100}', value) is not None


def unique_fields(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError('duplicate proof fields')
    return value


def for_service(service):
    instance = getattr(service, 'n', {}).get('WORKBENCH_INSTANCE_ID')
    if not runtime_identity(instance):
        return None
    return LocalFileWriteProofs(service.root, service.state, instance)


class LocalFileWriteProofs:
    def __init__(self, root, state, instance):
        if not runtime_identity(instance):
            raise ValueError('invalid write runtime identity')
        self.runtime_instance = instance
        self.directory = Path(state).resolve() / 'file_write_drains'
        identity = [os.path.normcase(str(Path(root).resolve())), os.path.normcase(str(Path(state).resolve()))]
        self.installation = hashlib.sha256(json.dumps(identity, separators=(',', ':')).encode('utf-8')).hexdigest()

    def record(self, ledger):
        with ledger.lock:
            if not ledger.closed or ledger.busy_tasks():
                raise RuntimeError('local write drain is not complete')
            value = {'schema': 1, 'installation': self.installation, 'write_nonce': ledger.nonce,
                     'runtime_instance': self.runtime_instance, 'final_generation': ledger.generation,
                     'admission_closed': True, 'workers_settled': True}
        # Admission is irrevocably closed before this snapshot. No worker from
        # this nonce can start after the proof is persisted.
        atomic_json(self.directory / (ledger.nonce + '.json'), value)

    def query(self, epoch, current_epoch):
        if not isinstance(epoch, str) or not re.fullmatch(r'[0-9a-f]{32}:[1-9][0-9]{0,15}', epoch):
            return None
        nonce, ordinal = epoch.split(':')
        generation = int(ordinal)
        if generation > 9007199254740991 or current_epoch.split(':')[0] == nonce:
            return None
        path = self.directory / (nonce + '.json')
        try:
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or getattr(info, 'st_file_attributes', 0) & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0):
                return None
            with path.open('rb') as stream:
                raw = stream.read(2049)
            if len(raw) > 2048:
                return None
            value = json.loads(raw, object_pairs_hook=unique_fields)
        except (OSError, ValueError, UnicodeError):
            return None
        keys = {'schema', 'installation', 'write_nonce', 'runtime_instance', 'final_generation',
                'admission_closed', 'workers_settled'}
        if (type(value) is not dict or set(value) != keys or type(value['schema']) is not int or value['schema'] != 1 or
                value['installation'] != self.installation or value['write_nonce'] != nonce or
                not runtime_identity(value['runtime_instance']) or value['runtime_instance'] == self.runtime_instance or
                type(value['final_generation']) is not int or not generation <= value['final_generation'] <= 9007199254740991 or
                value['admission_closed'] is not True or value['workers_settled'] is not True):
            return None
        return {'write_epoch': epoch, 'current_write_epoch': current_epoch, 'state': 'drained', 'settled': True,
                'proof_kind': 'prior_runtime_drain', 'previous_runtime_instance': value['runtime_instance'],
                'current_runtime_instance': self.runtime_instance}
