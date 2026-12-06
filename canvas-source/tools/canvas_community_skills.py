"""Import author-published text packages from the LibTV community into the canvas."""
import json
import re
from io import BytesIO
from urllib.parse import quote, urlencode, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

import httpx
from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import ValidationError

from tools.chat_skills import ChatSkillInput


COMMUNITY = "https://api.liblib.tv/api/community/skill"
BASE = COMMUNITY + "/template"


def public_data(method, path, *, base=BASE, **kwargs):
    try:
        response = httpx.request(method, base + path, timeout=12, **kwargs)
        response.raise_for_status()
        body = response.json()
    except (ValueError, httpx.HTTPError) as exc:
        raise HTTPException(502, "暂时无法读取 LibTV 社区，请重试。") from exc
    if not isinstance(body, dict) or body.get("code") != 0 or not isinstance(body.get("data"), dict):
        raise HTTPException(502, "LibTV 社区未返回可读的技能资料。")
    return body["data"]


def card(row):
    return {"id": row["templateUuid"], "title": row["name"], "version": row.get("version") or "",
            "snapshot": str(row.get("snapshotId") or ""), "description": row.get("description") or "",
            "cover_url": row.get("coverUrl") or "", "author": row.get("nickname") or row.get("ownerName") or "",
            "public": row.get("showMarkdown") is True, "result_type": row.get("resultType")}


def case_previews(row):
    urls = [item["productionCaseUrl"] for item in row.get("caseItems") or []
            if isinstance(item, dict) and item.get("productionCaseUrl")]
    previews = []
    for url in urls or row.get("productionCaseUrls") or []:
        if not isinstance(url, str):
            continue
        try:
            parsed = urlsplit(url)
        except ValueError:
            continue
        if parsed.scheme != "https" or parsed.netloc.lower() not in {"libtv-res.liblib.art", "liblibai-online.liblib.cloud"}:
            continue
        suffix = parsed.path.lower().rsplit(".", 1)[-1]
        if suffix in {"png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"}:
            kind = "image"
        elif suffix in {"mp4", "mov", "webm", "m4v", "avi", "mkv"}:
            kind = "video"
        elif suffix in {"mp3", "wav", "m4a", "aac", "ogg", "flac"}:
            kind = "audio"
        elif suffix in {"md", "txt", "pdf"}:
            kind = suffix
        else:
            continue
        previews.append({"type": kind, "url": url})
    return previews


def read_package(row):
    if row.get("showMarkdown") is not True:
        raise ValueError("作者未公开技能原文，可在 LibTV 使用。")
    snapshot = row.get("snapshotData") or {}
    if isinstance(snapshot, str):
        snapshot = json.loads(snapshot)
    if not isinstance(snapshot, dict) or snapshot.get("showMarkdown") is False:
        raise ValueError("此版本没有可导入的公开技能包。")
    files = row.get("skillFiles") or snapshot.get("skillFiles") or []
    main = row.get("primarySkillFilePath") or snapshot.get("primarySkillFilePath") or "SKILL.md"
    if not isinstance(files, list) or not isinstance(main, str) or main.casefold() != "skill.md":
        raise ValueError("技能文件清单无效。")
    instructions = row.get("markdownContent") or snapshot.get("markdownContent")
    references = []
    seen = set()
    for file in files:
        if not isinstance(file, dict) or not isinstance(file.get("content"), str):
            raise ValueError("技能含有当前本地文字执行器无法读取的文件。")
        path = file.get("path")
        if not isinstance(path, str) or path.casefold() in seen:
            raise ValueError("技能文件名缺失或重复。")
        seen.add(path.casefold())
        if path.casefold() == main.casefold():
            instructions = file["content"]
        else:
            references.append({"path": path, "content": file["content"]})
    if (files and main.casefold() not in seen) or not isinstance(instructions, str) or not instructions.strip():
        raise ValueError("公开技能缺少完整主文。")
    query = urlencode({"templateUuid": row["templateUuid"], "version": row.get("version") or ""})
    try:
        return ChatSkillInput(title=row["name"], description=row.get("description") or "", category="LibTV 社区",
                             input_mode="text_or_image", instructions=instructions, reference_files=references,
                             cover_url=row.get("coverUrl") or "", author=row.get("nickname") or row.get("ownerName") or "",
                             source_url=BASE + "/detail?" + query, source_note=f"LibTV 社区公开版本 {row.get('version') or ''}",
                             material_guide=row.get("inputType") or "", prompt_guide=row.get("useScenario") or "")
    except ValidationError as exc:
        raise ValueError("技能含有本地不支持的文件类型、路径或文本长度。") from exc


def routes(store):
    api = APIRouter(prefix="/api/canvas/community-skills")

    @api.get("")
    def browse(query: str = Query("", max_length=120), page: int = Query(1, ge=1), tag_id: int | None = Query(None, gt=0)):
        request = {"page": page, "pageSize": 20, "query": query}
        if tag_id is not None:
            request["tagId"] = tag_id
        data = public_data("POST", "/feed/stream", json=request)
        return {"skills": [card(row) for row in data.get("list", []) if row.get("templateUuid") and row.get("name")],
                "has_more": bool(data.get("hasMore"))}

    @api.get("/categories")
    def categories():
        data = public_data("GET", "/tag/list", base=COMMUNITY, params={"parentTagId": 0})
        return {"categories": [{"id": tag["id"], "label": tag["tagLabel"], "code": tag.get("code") or ""}
                               for tag in data.get("tagList", data.get("items", []))
                               if tag.get("tagStatus") != 0 and tag.get("id") and tag.get("tagLabel")]}

    def detail(template_id, version, snapshot):
        if not re.fullmatch(r"[a-f0-9]{32}", template_id):
            raise HTTPException(422, "无效的社区技能编号。")
        row = public_data("GET", "/detail", params={"templateUuid": template_id, "version": version}).get("skill") or {}
        if row.get("templateUuid") != template_id or row.get("version") != version or str(row.get("snapshotId")) != snapshot:
            raise HTTPException(409, "社区技能版本已更新，请重新选择。")
        return row

    @api.get("/{template_id}")
    def inspect(template_id: str, version: str = Query(min_length=1, max_length=80), snapshot: str = Query(pattern=r"^\d{1,24}$")):
        row = detail(template_id, version, snapshot)
        skill = card(row)
        tag = next(iter(row.get("tags") or []), {})
        skill.update(author=row.get("ownerName") or skill["author"], avatar=row.get("ownerAvatar") or "", cases=case_previews(row),
                     category=tag.get("tagLabel") or tag.get("name") or "", usage_count=row.get("useUv"),
                     like_count=row.get("likeCount"), shareable=row.get("auditStatus") == 1,
                     scenario=row.get("useScenario") or "", input_type=row.get("inputType") or "",
                     output_content=row.get("outputContent") or "")
        if skill["usage_count"] is None:
            skill["usage_count"] = row.get("usePv")
        try:
            package = read_package(row)
        except (ValueError, HTTPException) as exc:
            return {"skill": skill, "reason": exc.detail if isinstance(exc, HTTPException) else str(exc)}
        return {"skill": skill, "instructions": package.instructions, "reference_files": [f.model_dump() for f in package.reference_files],
                "reason": "" if row.get("resultType") == 1 else "本机可查看和下载此模板的公开文件。"}

    @api.get("/{template_id}/files")
    def download(template_id: str, version: str = Query(min_length=1, max_length=80), snapshot: str = Query(pattern=r"^\d{1,24}$")):
        row = detail(template_id, version, snapshot)
        try:
            package = read_package(row)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        archive = BytesIO()
        with ZipFile(archive, "w", ZIP_DEFLATED) as bundle:
            bundle.writestr("SKILL.md", package.instructions.encode("utf-8"))
            for file in package.reference_files:
                bundle.writestr(file.path, file.content.encode("utf-8"))
        return Response(archive.getvalue(), media_type="application/zip", headers={
            "Content-Disposition": "attachment; filename*=UTF-8''" + quote(f"{package.title}-{version}.zip", safe="")})

    @api.post("/{template_id}")
    def install(template_id: str, version: str = Query(min_length=1, max_length=80), snapshot: str = Query(pattern=r"^\d{1,24}$")):
        row = detail(template_id, version, snapshot)
        try:
            package = read_package(row)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if row.get("resultType") != 1:
            raise HTTPException(422, "此模板尚未接入本机技能执行。")
        return {"skill": store.import_community(package, template_id, snapshot)}

    return api
