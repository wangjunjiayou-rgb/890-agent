"""Read only files imported for this owner by the attachment upload endpoint."""
import hashlib
import json
from pathlib import Path
import re

from ..artifact_access import open_registered_file
from ..attachment_upload import MAX_FILE_BYTES, MAX_ROOTS, MAX_TOTAL_BYTES


def load(service, owner, tokens):
    if (not isinstance(tokens,list) or len(tokens)>MAX_ROOTS
            or any(not isinstance(t,str) or not re.fullmatch('[a-f0-9]{32}',t) for t in tokens)
            or len(set(tokens))!=len(tokens)):
        raise ValueError('无效或重复的 WSL 附件，请重新添加。')
    rows = []
    size = image_size = 0
    receipt_dir = service.directory(owner)/'wsl-upload-receipts'
    for token in tokens:
        try:
            record = json.loads((receipt_dir/(token+'.json')).read_text('utf8'))
        except FileNotFoundError:
            raise ValueError('找不到此用户上传的附件，请重新添加。') from None
        ref = record['ref']
        name = ref['name']
        if (ref['attachment_id']!=token or not re.fullmatch('[0-9a-f]{32}',record['batch'])
                or not isinstance(name,str) or Path(name).name!=name or name in {'.','..'}):
            raise ValueError('附件记录无效。')
        expected = record['identity']['st_size']
        size += expected
        if not 0<=expected<=MAX_FILE_BYTES or size>MAX_TOTAL_BYTES:
            raise ValueError('本次所选附件超过上传大小限制。')
        if ref['mime'] in {'image/png','image/jpeg','image/gif','image/webp'}:
            image_size += expected
            if image_size>8*1024*1024:
                raise ValueError('WSL 对话每次最多发送 8 MB 图片。')
        root = Path(service.n['output_path_for']('', 'input')).resolve()
        with open_registered_file(root/'agent_attachments'/record['batch']/name,record['identity']) as handle:
            content=handle.read(expected+1)
        if len(content)!=expected or hashlib.sha256(content).hexdigest()!=record['sha256']:
            raise ValueError('附件内容已改变，请重新添加。')
        rows.append((ref,record['sha256'],content))
    return rows
