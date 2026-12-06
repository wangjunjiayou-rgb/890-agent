import posixpath
import re


def validate(request,value,require,integer,absolute):
    tree=request['action']=='tree'
    common={'items','limit','scan_complete','complete','truncated','scanned_entries','issues'}
    fields=common|({'path','snapshot','next_offset'} if tree else {'query','mode','ignore_policy'})
    require(set(value)==fields)
    require(value['limit']==(100 if tree else 50) and type(value['limit']) is int)
    require(all(type(value[key]) is bool for key in ('scan_complete','complete','truncated')))
    require(integer(value['scanned_entries'],0,20000))
    require(type(value['issues']) is list and len(value['issues'])<=4 and all(i in {'unsupported_path','scan_limit','directory_unavailable'} for i in value['issues']))
    require(type(value['items']) is list and len(value['items'])<=value['limit'])
    roots={root['root_id']:root for root in request['roots']}
    seen=set()
    for item in value['items']:
        require(type(item) is dict and set(item)=={'root_id','root','path','label','kind','relative_directory','modified_at'}| (set() if tree else {'label_fragments','path_fragments'}))
        root=roots.get(item['root_id']);require(root is not None and item['root']==root['path'])
        path=item['path']
        require(isinstance(path,str) and 0<len(path)<=4096 and not path.startswith('/') and '\\' not in path and '..' not in path.split('/') and not any(ord(c)<32 for c in path) and posixpath.normpath(path)==path)
        require(item['label']==posixpath.basename(path) and item['relative_directory']==posixpath.dirname(path))
        require(item['kind'] in {'file','directory'} and integer(item['modified_at'],-(1<<63),(1<<63)-1))
        actual=posixpath.join(root['path'],path);require(absolute(actual) and actual not in seen);seen.add(actual)
        if tree:require(posixpath.dirname(path)==request['path'])
        else:
            for field,text in (('label_fragments',item['label']),('path_fragments',path)):
                fragments=item[field];length=len(text.encode('utf-16-le',errors='surrogatepass'))//2
                require(type(fragments) is list and len(fragments)<=length)
                previous=0
                for fragment in fragments:
                    require(type(fragment) is dict and set(fragment)=={'startOffset','endOffset'})
                    require(integer(fragment['startOffset'],previous,length) and integer(fragment['endOffset'],fragment['startOffset']+1,length))
                    previous=fragment['endOffset']
    if tree:
        require(value['path']==request['path'])
        snapshot=value['snapshot'];next_offset=value['next_offset'];offset=(request.get('cursor') or {}).get('offset',0)
        require((isinstance(snapshot,str) and re.fullmatch('[0-9a-f]{64}',snapshot) is not None) if value['scan_complete'] else snapshot is None)
        require(next_offset is None or (value['scan_complete'] and integer(next_offset,1,20000) and next_offset==offset+len(value['items']) and len(value['items'])==100))
        require(value['complete']==(value['scan_complete'] and next_offset is None))
        if value['scan_complete']:require(value['truncated']==(next_offset is not None))
        if request.get('cursor'):require(snapshot==request['cursor']['snapshot'])
        if next_offset is not None:require(value['truncated'])
    else:
        require(value['query']==request['query'] and value['mode']=='search' and value['ignore_policy']=='project-rules')
        require(value['complete']==(value['scan_complete'] and not value['truncated']))
    return value
