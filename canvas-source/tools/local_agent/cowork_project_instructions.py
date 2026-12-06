"""Read local Cowork project descriptions for explicitly registered destination roots."""
import os
from contextlib import ExitStack
from pathlib import Path, PurePosixPath
import stat

from . import configuration_native, cowork_source_matching
from .cowork_project_routes import local_root_key
from .cowork_sources import _Reader, _spaces, windows_roots
from .session_import_sources import _directories

HEADING = '## Imported Claude Cowork project instructions'
LEGACY_HEADING = '## Claude Cowork Migration'


def read_spaces(destination_paths):
    selected = {key for path in destination_paths if (key := local_root_key(path)) is not None}
    if not selected:
        return {}
    locations = windows_roots(str(configuration_native._profile_directory()),
                              os.environ.get('LOCALAPPDATA'), os.environ.get('APPDATA'))
    result = {}
    with ExitStack() as held:
        roots = {}
        for index, location in enumerate(locations):
            root = Path(location)
            try:
                _directories(held, root / 'local-agent-mode-sessions')
            except (FileNotFoundError, NotADirectoryError):
                continue
            roots[str(index)] = root
        reader = _Reader(roots, held, None)
        accounts = {}
        for index in roots:
            for account, info in reader.entries_at(index, PurePosixPath('local-agent-mode-sessions')):
                if stat.S_ISDIR(info.st_mode):
                    for org, info in reader.entries_at(index, account):
                        if stat.S_ISDIR(info.st_mode):
                            accounts.setdefault((account.name.casefold(),org.name.casefold()),[]).append((index,org))
        for account, caches in accounts.items():
            spaces = {}
            proofs = {}
            for index, org in caches:
                try:
                    document, proof = reader.document(index, org / 'spaces.json')
                    rows = _spaces(document)
                except FileNotFoundError:
                    continue
                for row in rows:
                    sid = row['id']
                    if sid in spaces:
                        continue
                    spaces[sid] = row
                    proofs[sid] = proof
            possible = {}
            for sid, row in spaces.items():
                folders = row.get('folders',row.get('userSelectedFolders',[]))
                paths = [p if isinstance(p,str) else p['path'] for p in folders]
                if any(local_root_key(path) in selected for path in paths if path):
                    possible[sid] = row
            targets, _, _ = cowork_source_matching.targets(possible, roots.values(), reader.check)
            for sid, target in targets:
                result.setdefault(target, (account,sid,proofs[sid],spaces[sid].get('instructions','')))
    return result


def content(existing, instructions):
    text = (existing or b'').decode('utf8')
    if any(line.strip() in (HEADING, LEGACY_HEADING) for line in text.split('\n')):
        return None
    extra = instructions.strip()
    separator = '' if not text or text.endswith('\n\n') else '\n' if text.endswith('\n') else '\n\n'
    return (text + separator + HEADING + ('\n\n' + extra if extra else '') + '\n').encode('utf8')



