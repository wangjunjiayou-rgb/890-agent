"""Local prop library for self-contained glTF 2.0 and Gaussian splat scenes."""
import base64
import binascii
import hashlib
import json
import os
import re
import struct
import unicodedata
import uuid
from pathlib import Path

from fastapi import File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from tools.workspace_state import atomic_json


LIMIT = 50 * 1024 * 1024
ROOT_URL = "/api/canvas-director-models"
BUFFER_MIMES = {"application/octet-stream", "application/gltf-buffer"}
IMAGE_MIMES = {"image/png", "image/jpeg", "image/webp", "image/ktx2", "image/avif"}
COMPONENT_BYTES={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4}
SHAPES={"SCALAR":(1,1),"VEC2":(1,2),"VEC3":(1,3),"VEC4":(1,4),"MAT2":(2,2),"MAT3":(3,3),"MAT4":(4,4)}


def reject(detail):
    raise HTTPException(422, detail)


def inline_size(uri, types):
    if not isinstance(uri, str):
        reject("模型资源 URI 无效")
    header, comma, payload = uri.partition(",")
    if not comma or not any(header == "data:"+mime+";base64" for mime in types):
        reject("请将纹理和缓冲区嵌入 GLB 文件后导入")
    try:
        return len(base64.b64decode(payload, validate=True))
    except (ValueError, binascii.Error):
        reject("模型中的内嵌资源编码无效")


def rows(document, key):
    value = document.get(key, [])
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        reject("GLB 的 "+key+" 格式无效")
    return value


def index(value, sequence):
    return type(value) is int and 0 <= value < len(sequence)


def read_chunks(data):
    if len(data) < 20 or struct.unpack_from("<4sII", data) != (b"glTF", 2, len(data)):
        reject("请选择完整的 glTF 2.0 二进制文件")
    pos, doc, binary, first_end = 12, None, 0, 0
    while pos < len(data):
        if pos+8 > len(data):
            reject("GLB 块头不完整")
        size, kind = struct.unpack_from("<I4s", data, pos)
        end = pos+8+size
        if end>len(data) or size%4:
            reject("GLB 块长度无效")
        if pos==12:
            if kind!=b"JSON":
                reject("GLB 缺少首个 JSON 块")
            try:
                doc=json.loads(data[pos+8:end].decode("utf-8"))
            except (ValueError, RecursionError):
                reject("GLB 场景 JSON 无效")
            first_end=end
        elif kind==b"JSON" or (kind==b"BIN\0" and pos!=first_end):
            reject("GLB 块顺序无效")
        elif kind==b"BIN\0":
            binary=size
        pos=end
    return doc, binary


def validate_resources(doc, binary):
    buffers=rows(doc,"buffers")
    for i,b in enumerate(buffers):
        length=b.get("byteLength")
        if type(length) is not int or length<=0:
            reject("GLB 缓冲区长度无效")
        if "uri" in b:
            if inline_size(b["uri"],BUFFER_MIMES)!=length:
                reject("内嵌缓冲区长度不匹配")
        elif i!=0 or not 0<=binary-length<=3:
            reject("GLB 二进制缓冲区缺失或截断")
    views=rows(doc,"bufferViews")
    for v in views:
        off,size=v.get("byteOffset",0),v.get("byteLength")
        if not index(v.get("buffer"),buffers) or type(off) is not int or type(size) is not int or off<0 or size<=0 or off+size>buffers[v["buffer"]]["byteLength"]:
            reject("GLB 缓冲区视图越界")
    for image in rows(doc,"images"):
        if "uri" in image:
            inline_size(image["uri"],IMAGE_MIMES)
        elif not index(image.get("bufferView"),views) or image.get("mimeType") not in IMAGE_MIMES:
            reject("GLB 缺少受支持的内嵌纹理")
    # Extension resources must also stay in the model. Metadata is never fetched.
    pending=[doc]
    while pending:
        value=pending.pop()
        if isinstance(value,list):
            pending.extend(value)
        elif isinstance(value,dict):
            for k,v in value.items():
                if k=="uri" and (not isinstance(v,str) or not v.startswith("data:")):
                    reject("模型包含外部资源，请重新导出自包含 GLB")
                if k!="extras" and isinstance(v,(list,dict)):
                    pending.append(v)
    return views


def validate_geometry(doc, views):
    meshes,nodes,scenes=rows(doc,"meshes"),rows(doc,"nodes"),rows(doc,"scenes")
    if not scenes or not index(doc.get("scene",0),scenes) or not meshes:
        reject("该 GLB 缺少可显示的道具场景")
    accessors=rows(doc,"accessors")
    for mesh in meshes:
        primitives=rows(mesh,"primitives")
        if not primitives or any(not isinstance(p.get("attributes"),dict) or not index(p["attributes"].get("POSITION"),accessors) for p in primitives):
            reject("GLB 网格缺少有效的顶点位置")
    for a in accessors:
        shape,component,count=a.get("type"),a.get("componentType"),a.get("count")
        if not isinstance(shape,str) or shape not in SHAPES or type(component) is not int or component not in COMPONENT_BYTES or type(count) is not int or count<1:
            reject("GLB 顶点数据无效")
        columns,components=SHAPES[shape]
        column_bytes=COMPONENT_BYTES[component]*components
        padded_column=column_bytes if columns==1 else ((column_bytes+3)//4)*4
        width=padded_column*columns
        if width*count>4*LIMIT:
            reject("道具的解码顶点数据过大")
        if "bufferView" in a:
            if not index(a["bufferView"],views):
                reject("GLB 顶点引用无效")
            view=views[a["bufferView"]]
            offset,stride=a.get("byteOffset",0),view.get("byteStride",width)
            if type(offset) is not int or offset<0 or type(stride) is not int or stride<width:
                reject("GLB 顶点偏移或步长无效")
            last_element_end=offset+(count-1)*stride+width-(padded_column-column_bytes)
            if last_element_end>view["byteLength"]:
                reject("GLB 顶点数据不完整")
    roots=scenes[doc.get("scene",0)].get("nodes")
    if not isinstance(roots,list):
        reject("GLB 缺少场景节点")
    seen,stack,visible=set(),list(roots),False
    while stack:
        n=stack.pop()
        if not index(n,nodes) or n in seen:
            reject("GLB 场景节点索引或层级无效")
        item=nodes[n]
        seen.add(n)
        if "mesh" in item:
            if not index(item["mesh"],meshes):
                reject("GLB 场景引用了无效的网格")
            visible=True
        children=item.get("children",[])
        if not isinstance(children,list):
            reject("GLB 子节点列表无效")
        stack.extend(children)
    if not visible:
        reject("所选 GLB 场景中没有道具网格")


def validate(data):
    document, binary_size=read_chunks(data)
    if not isinstance(document, dict) or not isinstance(document.get("asset"),dict) or document["asset"].get("version")!="2.0":
        reject("目前支持 glTF 2.0 场景")
    views=validate_resources(document,binary_size)
    validate_geometry(document,views)


def validate_splats(data):
    """Check the complete KSplat 0.1 section table before it is persisted."""
    if len(data)<5120 or data[:2]!=b"\x00\x01":
        reject("请选择完整的 KSplat 0.1 点云")
    sections, loaded, capacity, count, compression=struct.unpack_from("<4IH",data,4)
    start=4096+sections*1024
    strides=((44,80,140),(24,42,72),(24,33,48))
    if not 0<loaded<=sections or start>len(data) or not 0<count<=capacity or compression>=len(strides):
        reject("点云文件头无效")
    offset,total=start,0
    for i in range(sections):
        base=4096+i*1024
        points,buckets=struct.unpack_from("<I4xI",data,base+4)
        bucket_bytes=struct.unpack_from("<H",data,base+20)[0]
        partial=struct.unpack_from("<I",data,base+36)[0]
        degree=struct.unpack_from("<H",data,base+40)[0]
        if degree>2 or partial>buckets:
            reject("点云分段格式无效")
        offset+=points*strides[compression][degree]+buckets*bucket_bytes+4*partial
        total+=points
    if offset!=len(data) or total!=capacity:
        reject("点云文件缺少数据或长度不符")


def register(app, data_dir):
    folder=Path(data_dir)/"canvas_director_models"

    @app.post(ROOT_URL)
    def upload(file: UploadFile = File(...)):
        name=unicodedata.normalize("NFC",(file.filename or "").replace("\\","/").rsplit("/",1)[-1].strip())
        suffix=Path(name).suffix.lower()
        if suffix not in {".glb",".ksplat"} or not Path(name).stem.strip() or any(ord(c)<32 for c in name):
            reject("请选择带有文件名的 GLB 模型或 KSplat 点云")
        if file.size is not None and file.size>LIMIT:
            raise HTTPException(413,"道具模型不能超过 50 MiB")
        data=file.file.read(LIMIT+1)
        if len(data)>LIMIT:
            raise HTTPException(413,"道具模型不能超过 50 MiB")
        (validate_splats if suffix==".ksplat" else validate)(data)
        digest=hashlib.sha256(name.encode()+b"\0")
        digest.update(data)
        key=digest.hexdigest()
        item={"id":key,"name":name,"url":ROOT_URL+"/"+key+"/content","size":len(data)}
        folder.mkdir(parents=True,exist_ok=True)
        target=folder/(key+suffix)
        if not target.is_file():
            temp=folder/(uuid.uuid4().hex+".tmp")
            try:
                temp.write_bytes(data)
                os.replace(temp,target)
            finally:
                temp.unlink(missing_ok=True)
        if not target.with_suffix(".json").is_file():
            atomic_json(target.with_suffix(".json"),item)
        return item

    @app.get(ROOT_URL)
    def library():
        records=sorted(folder.glob("*.json"),key=lambda p:p.stat().st_mtime,reverse=True)
        return {"models":[json.loads(p.read_bytes()) for p in records if p.with_suffix(".glb").is_file() or p.with_suffix(".ksplat").is_file()]}

    @app.get(ROOT_URL+"/{key}/content")
    @app.head(ROOT_URL+"/{key}/content",include_in_schema=False)
    def content(key:str):
        if not re.fullmatch(r"[0-9a-f]{64}",key):
            raise HTTPException(404,"找不到该道具模型")
        metadata=folder/(key+".json")
        path=metadata.with_suffix(".glb")
        if not path.is_file():
            path=metadata.with_suffix(".ksplat")
        if not metadata.is_file() or not path.is_file():
            raise HTTPException(404,"找不到该道具模型")
        return FileResponse(path,media_type="model/gltf-binary" if path.suffix==".glb" else "application/octet-stream",
                            filename=json.loads(metadata.read_bytes())["name"],content_disposition_type="inline",
                            headers={"X-Content-Type-Options":"nosniff","X-Model-Format":path.suffix[1:]})
