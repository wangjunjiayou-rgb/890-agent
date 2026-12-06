"""Manual confirmation of Cowork project roots; never called by automatic sync."""
from collections import OrderedDict
from copy import deepcopy
import json
import os
from pathlib import Path
import threading
import uuid

from .cowork_sources import CoworkSources
from .file_open_with import _directory_grant
from .ledger import LedgerConflictError
from .workspace import WorkspaceConflict


class CoworkProjectRegistration:
    def __init__(self, service, owner, *, sources=None):
        self.service, self.owner = service, owner
        self.sources = sources
        self._plans, self._lock = OrderedDict(), threading.RLock()

    def _source_store(self):
        sources = self.sources or self.service.chat_imports(self.owner).cowork_sources
        if not isinstance(sources, CoworkSources) or sources.service is not self.service:
            raise ValueError('Cowork 项目来源不可用。')
        return sources

    def _metadata(self, grant_id, items):
        return self._source_store().selection_metadata(self.owner, grant_id, items)

    def prepare(self, missing, *, grant_id, items):
        metadata = self._metadata(grant_id, items)
        if not isinstance(missing, dict) or not set(missing) <= set(metadata):
            raise ValueError('Cowork 待添加项目不属于此次选择。')
        store = self.service.project_store(self.owner)
        expected = store.registration_snapshot()
        groups = {}
        for source_id, raw in missing.items():
            source = metadata[source_id]
            if source['workspace_kind'] != 'project' or raw != source['source_project']:
                raise WorkspaceConflict('Cowork 项目来源已改变，请重新检测。')
            if not isinstance(raw, str) or not raw or '\0' in raw or not Path(raw).is_absolute():
                continue
            try:
                # Reject network/reparse paths before the normal validator touches them.
                with _directory_grant(Path(raw)) as identity:
                    directory = store.validate_directory(raw)
                    if os.path.normcase(str(directory)) != os.path.normcase(os.path.normpath(raw)):
                        raise ValueError('项目文件夹真实路径与显示路径不符。')
            except (ValueError, OSError, WorkspaceConflict):
                continue
            key = os.path.normcase(str(directory))
            if key not in groups:
                groups[key] = {'path': str(directory), 'identity': list(identity), 'source_ids': []}
            groups[key]['source_ids'].append(source_id)
        token = uuid.uuid4().hex
        plan = {'grant_id': grant_id, 'items': deepcopy(items), 'metadata': metadata,
                'expected': expected, 'groups': list(groups.values())}
        with self._lock:
            self._plans[token] = plan
            while len(self._plans) > 64:
                self._plans.popitem(last=False)
        return token, [{'path': row['path'], 'chat_count': len(row['source_ids']),
                        'source_ids': list(row['source_ids'])} for row in plan['groups']]

    def confirm(self, plan, *, grant_id, items):
        with self._lock:
            captured = deepcopy(self._plans.get(plan)) if isinstance(plan, str) else None
        if captured is None:
            raise WorkspaceConflict('项目确认已失效，请重新检测并确认。')
        if captured['grant_id'] != grant_id or captured['items'] != items:
            raise WorkspaceConflict('此次导入选择已改变，请重新确认项目。')
        if self._metadata(grant_id, items) != captured['metadata']:
            raise WorkspaceConflict('Cowork 项目来源已改变，请重新检测。')
        store = self.service.project_store(self.owner)
        result = {'projects': [], 'failures': []}
        sources = self._source_store()
        with sources._database(self.owner) as (_, db, held, _):
            # Serialize revocation/offer updates with the confirmed writes. This
            # read transaction creates no source grant and reads no transcript.
            db.execute('BEGIN IMMEDIATE')
            group, _ = sources._grant(db, grant_id, held)
            for item in items:
                current = db.execute('SELECT revision,record FROM cowork_source_offers WHERE source_id=? AND group_key=?',
                    (item['source_id'], group['group_key'])).fetchone()
                if (current is None or current['revision'] != item['revision'] or
                        {key: json.loads(current['record'])[key] for key in ('workspace_kind','source_project')}
                        != captured['metadata'][item['source_id']]):
                    raise WorkspaceConflict('Cowork 项目来源已改变，请重新检测。')
            for row in captured['groups']:
                try:
                    project = store.register_confirmed_root(row['path'], row['identity'], captured['expected'])
                except (ValueError, OSError, LedgerConflictError, WorkspaceConflict) as error:
                    result['failures'].append({'path': row['path'], 'source_ids': row['source_ids'], 'detail': str(error)})
                else:
                    result['projects'].append(project)
        return result
