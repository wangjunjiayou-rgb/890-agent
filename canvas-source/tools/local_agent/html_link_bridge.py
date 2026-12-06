"""Private, click-only link channel for compiled, cross-origin HTML previews."""
from __future__ import annotations

import json
import re
from urllib.parse import urlsplit


def _json(value):
    return json.dumps(value, ensure_ascii=True, separators=(',', ':')).replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')


def _origin(value):
    parsed = urlsplit(value)
    if parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('Invalid preview origin.')
    if parsed.path not in {'', '/'} or parsed.query or parsed.fragment:
        raise ValueError('Expected an origin, not a URL.')
    return parsed.scheme + '://' + parsed.netloc


def _hrefs(values):
    result = list(values)
    if any(not isinstance(item, str) or not re.fullmatch(r'https://890-preview-link\.invalid/[A-Za-z0-9_-]{16,100}', item) for item in result):
        raise ValueError('Invalid compiled link set.')
    return result


def _prefix_end(contents):
    """Keep the actual doctype ahead of the injected script, including quirks mode."""
    prefix = re.match(r'\A\ufeff?\s*', contents).end()
    if not re.match(r'<!doctype\b', contents[prefix:], re.I):
        return prefix
    quote = None
    for offset in range(prefix + 9, len(contents)):
        char = contents[offset]
        if quote:
            if char == quote:
                quote = None
        elif char in {'"', "'"}:
            quote = char
        elif char == '>':
            return offset + 1
    raise ValueError('Unterminated compiled doctype.')


def render_document(compiled, *, shell_origin, session_id, generation, hrefs):
    """Insert the first script; this does not sanitize or execute the document."""
    config = _json({'origin': _origin(shell_origin), 'session': session_id,
                    'generation': generation, 'hrefs': _hrefs(hrefs)})
    script = r'''<script>(()=>{'use strict';
const config=CONFIG;
const parentWindow=window.parent;
const sendWindow=window.postMessage.bind(parentWindow);
const add=EventTarget.prototype.addEventListener.bind(window);
const prevent=Function.prototype.call.bind(Event.prototype.preventDefault);
const stop=Function.prototype.call.bind(Event.prototype.stopImmediatePropagation);
const path=Function.prototype.call.bind(Event.prototype.composedPath);
const attribute=Function.prototype.call.bind(Element.prototype.getAttribute);
const localName=Function.prototype.call.bind(Object.getOwnPropertyDescriptor(Element.prototype,'localName').get);
const namespace=Function.prototype.call.bind(Object.getOwnPropertyDescriptor(Element.prototype,'namespaceURI').get);
const documentRoot=Object.getOwnPropertyDescriptor(Document.prototype,'documentElement').get.bind(document),initialRoot=documentRoot();
const allowed=new Set(config.hrefs),has=Set.prototype.has.bind(allowed);
const channel=new MessageChannel(),port=channel.port1;
const send=MessagePort.prototype.postMessage.bind(port),close=MessagePort.prototype.close.bind(port);
let active=true;
add('click',event=>{
 if(!active||!event.isTrusted||event.button!==0||documentRoot()!==initialRoot)return;
 const nodes=path(event);
 for(let i=0;i<nodes.length;i++){
  const node=nodes[i];let name;
  try{name=localName(node);if(namespace(node)!=='http://www.w3.org/1999/xhtml')continue;}catch(_){continue;}
  if(name!=='a'&&name!=='area')continue;
  const href=attribute(node,'href');if(!has(href))return;
  prevent(event);stop(event);send({type:'follow',href});return;
 }
},true);
add('pagehide',event=>{if(active&&event.isTrusted){active=false;send({type:'closed'});close();}},true);
// The first script transfers outward before any original document script runs.
// No port is ever sent into the untrusted document's message-event queue.
sendWindow({type:'890-html-link-ready',session_id:config.session,generation:config.generation},config.origin,[channel.port2]);
})();</script>'''.replace('CONFIG', config)
    offset = _prefix_end(compiled)
    return compiled[:offset] + script + compiled[offset:]


def render_shell(document_url, *, app_origin, session_id, generation, hrefs):
    parsed = urlsplit(document_url)
    document_origin = _origin(parsed.scheme + '://' + parsed.netloc)
    app_origin = _origin(app_origin)
    if parsed.username or parsed.password or parsed.fragment:
        raise ValueError('Invalid preview document URL.')
    config = _json({'url': document_url, 'origin': document_origin, 'appOrigin': app_origin,
                    'session': session_id, 'generation': generation, 'hrefs': _hrefs(hrefs)})
    return '''<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block}</style><script>(()=>{'use strict';
const config=CONFIG;
if(location.origin===config.origin||location.origin===config.appOrigin)return;
const allowed=new Set(config.hrefs),frame=document.createElement('iframe');
frame.title='HTML preview';frame.setAttribute('sandbox','allow-scripts allow-same-origin');frame.referrerPolicy='no-referrer';
let admitted=false,closed=false,port=null,loads=0;
function close(){closed=true;if(port)port.close();port=null;}
window.addEventListener('pagehide',close);
frame.addEventListener('load',()=>{if(++loads>1)close();});
window.addEventListener('message',event=>{
 if(closed||admitted||event.source!==frame.contentWindow||event.origin!==config.origin)return;
 const data=event.data;
 if(!data||data.type!=='890-html-link-ready'||data.session_id!==config.session||data.generation!==config.generation||event.ports.length!==1)return;
 admitted=true;port=event.ports[0];
 port.onmessage=message=>{
  if(closed)return;
  const data=message.data;if(data?.type==='closed'){close();return;}
  if(data?.type!=='follow'||typeof data.href!=='string'||!allowed.has(data.href))return;
  parent.postMessage({type:'890-html-link',session_id:config.session,generation:config.generation,href:data.href},config.appOrigin);
 };
 port.start();
});
frame.src=config.url;
document.addEventListener('DOMContentLoaded',()=>document.body.appendChild(frame),{once:true});
})();</script>'''.replace('CONFIG', config)
