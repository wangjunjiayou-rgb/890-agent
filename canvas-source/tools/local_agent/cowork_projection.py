"""Ordered display projection of a host-pinned Cowork bundle; never a native import."""
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import uuid

from tools.workspace_state import atomic_json
from .artifact_access import file_identity, open_registered_file
from .cowork_snapshots import CoworkSnapshots
from .markdown_images import image_mime
from .session_import_messages import _assistant_text
from .session_import_sources import _directories, _json
from .workspace import WorkspaceConflict


_EXTENSIONS = {'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif',
               'image/webp':'.webp','image/bmp':'.bmp','image/avif':'.avif'}


def project_messages(service, owner, conversation_id, snapshots, operation_id, grant_id, *, created_at):
    """Called by the host only after native success/target verification.

    It also supports isolated display tests, which must not claim native success.
    Owner/cid scoped receipts and existing managed media survive service restart.
    This function does not create a conversation, seed, thread, grant or task.
    """
    if (type(snapshots) is not CoworkSnapshots or snapshots.sources.service is not service
            or not isinstance(conversation_id,str) or not re.fullmatch('[0-9a-f]{32}',conversation_id)
            or type(created_at) is not int):
        raise ValueError('Cowork 投影的宿主或目标聊天无效。')
    with snapshots.pin_existing(owner,operation_id,grant_id) as exact, ExitStack() as held:
        proof,document=exact['proof'],exact['document']
        binding={key:proof[key] for key in ('owner_scope','device','operation_id','grant_id','source_id','revision')}
        binding.update(conversation_id=conversation_id,input_sha256=hashlib.sha256(exact['contents']['input.json']).hexdigest())
        receipts=Path(service.directory(owner))/'desktop/cowork-projections'/conversation_id
        _directories(held,receipts,create=True)
        receipt=receipts/(operation_id+'.json')
        if receipt.exists():
            with open_registered_file(receipt,file_identity(receipt.lstat())) as stream:
                if json.load(stream)['binding']!=binding:
                    raise WorkspaceConflict('Cowork 图片投影已属于另一份导入内容。')

        images={}
        for message in document['messages']:
            # The original Cowork importer discards assistant images. Keep them
            # in the sealed provenance, but never display/send them as user input.
            if message['role']!='user':continue
            for block in message['content']:
                if block['type']!='image':continue
                raw=exact['contents'][block['path']]
                mime=image_mime(raw)
                if mime not in _EXTENSIONS or mime!=block['mime_type'].lower():
                    raise ValueError('Cowork 图片类型无法显示或与来源不符。')
                images[block['sha256']]=(raw,mime)

        scope=hashlib.sha256(_json([proof['owner_scope'],conversation_id]).encode()).hexdigest()
        relative='agent_attachments/cowork/'+scope
        media_root=Path(service.n['output_path_for']('', 'input')).resolve()
        target=media_root.joinpath(*relative.split('/'))
        refs={}
        if images:_directories(held,target,create=True)
        for digest,(raw,mime) in images.items():
            name=digest+_EXTENSIONS[mime];path=target/name
            if not path.exists():
                temporary=path.with_name(name+'.'+uuid.uuid4().hex+'.tmp')
                try:
                    with temporary.open('xb') as stream:
                        stream.write(raw);stream.flush();os.fsync(stream.fileno())
                    # Cowork admission is Windows-only. rename atomically publishes
                    # there and refuses an existing destination, unlike replace.
                    try:os.rename(temporary,path)
                    except FileExistsError:pass
                finally:temporary.unlink(missing_ok=True)
            with open_registered_file(path,file_identity(path.lstat())) as stream:
                if stream.read(len(raw)+1)!=raw:
                    raise WorkspaceConflict('Cowork 托管图片发生变化，未覆盖原文件。')
            refs[digest]=dict(kind='image',mime=mime,name=name,
                url=service.n['output_url_for'](relative+'/'+name,'input'))
        saved=dict(binding=binding,media=refs)
        if receipt.exists():
            with open_registered_file(receipt,file_identity(receipt.lstat())) as stream:
                if json.load(stream)!=saved:raise WorkspaceConflict('Cowork 图片投影回执已改变。')
        else:
            atomic_json(receipt,saved)
        storage=service.n.get('MEDIA_STORAGE_RUNTIME')
        if images and storage is not None:storage.invalidate()

        messages=[];timestamp=created_at;namespace=uuid.UUID(conversation_id)
        for index,message in enumerate(document['messages']):
            role=message['role'];blocks=[]
            if role not in ('user','assistant'):raise ValueError('Cowork 消息角色无效。')
            for block in message['content']:
                if block['type']=='text':
                    text=_assistant_text(block['text']) if role=='assistant' else block['text']
                    if text:blocks.append(dict(type='text',text=text))
                elif block['type']=='image' and role=='user':
                    blocks.append(dict(type='image',ref=refs[block['sha256']]))
            if not blocks:continue
            if type(message['timestamp_ms']) is int:timestamp=max(timestamp,message['timestamp_ms'])
            projected=dict(id=uuid.uuid5(namespace,'cowork\0'+str(index)).hex,role=role,
                content='\n'.join(block['text'] for block in blocks if block['type']=='text'),
                status='done',created_at=timestamp)
            if role=='user':projected['imported_content']=blocks
            messages.append(projected)
        return messages
