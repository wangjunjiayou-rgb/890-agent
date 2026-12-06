"""Resolve selected editor skills without interpreting their Markdown serialization."""
from pathlib import Path


def normalize(value):
    if not isinstance(value, list):
        raise ValueError('原生技能引用格式无效。')
    result, seen = [], set()
    for row in value:
        if (not isinstance(row, dict) or set(row) != {'name', 'path'}
                or any(not isinstance(part, str) or not part.strip()
                       or any(ord(char) < 32 or ord(char) == 127 for char in part) for part in row.values())
                or not Path(row['path']).is_absolute()):
            raise ValueError('原生技能引用格式无效。')
        identity = row['name'], row['path']
        if identity not in seen:
            seen.add(identity)
            result.append(dict(row))
    return result


def validate_text(value, references):
    if not references or not isinstance(value, str) or not value.strip():
        raise ValueError('原生技能执行正文格式无效。')
    return value


def resolve(service, owner, references, *, conversation_id=None, project_id=None, captured_configuration=None):
    if not references:
        return []
    from .skill_catalog_service import SkillCatalogService
    with service.lock:
        catalog = getattr(service, 'skill_catalogs', None)
        if catalog is None:
            catalog = service.skill_catalogs = SkillCatalogService(service)
    value = (catalog.list(owner, conversation_id=conversation_id, project_id=project_id)
        if captured_configuration is None else catalog.list_for_submission(owner, captured_configuration,
            conversation_id=conversation_id, project_id=project_id))
    referenceable = {row['path'] for row in value['reference_access']['entries'] if row['state'] == 'referenceable'}
    available = {(skill['name'], skill['path']) for row in value['data'] for skill in row['skills']
                 if skill['enabled'] is True and skill['path'] in referenceable}
    if any((row['name'], row['path']) not in available for row in references):
        raise ValueError('选中的技能已变更、停用或不可用，请重新选择后发送。')
    return [{'type': 'skill', **row} for row in references]
