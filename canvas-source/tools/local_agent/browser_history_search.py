"""Local word-prefix and quoted-phrase matching for managed browser history."""
import ctypes
import os
import re
from contextlib import contextmanager
from functools import lru_cache
from urllib.parse import urlsplit

_QUOTES = frozenset('"«»“”„')


@lru_cache(maxsize=1)
def _windows_icu():
    if os.name != 'nt':
        return None
    try:
        # Load only the Windows system copy. Break iterator offsets use UTF-16 units.
        dll = ctypes.CDLL('icu.dll', winmode=0x800)
        pointer, integer = ctypes.c_void_p, ctypes.c_int32
        error = ctypes.POINTER(integer)
        functions = {
            'ubrk_open': (pointer, [integer, ctypes.c_char_p, pointer, integer, error]),
            'ubrk_setText': (None, [pointer, ctypes.c_char_p, integer, error]),
            'ubrk_next': (integer, [pointer]),
            'ubrk_getRuleStatus': (integer, [pointer]),
            'ubrk_close': (None, [pointer]),
        }
        for name,(result,arguments) in functions.items():
            fn=getattr(dll,name)
            fn.restype,fn.argtypes=result,arguments
        return dll
    except (OSError, AttributeError):
        return None


@contextmanager
def _segmenter():
    icu = _windows_icu()
    error = ctypes.c_int32(0)
    iterator = icu.ubrk_open(1,None,None,0,ctypes.byref(error)) if icu else None
    if not iterator:
        yield lambda text: ((m[0],bool(m.lastgroup)) for m in re.finditer(r'(?P<word>\w+)|[^\w]',text))
        return
    def segments(text):
        raw = text.encode('utf-16-le',errors='replace')
        error.value=0
        icu.ubrk_setText(iterator,raw,len(raw)//2,ctypes.byref(error))
        if error.value>0:
            raise ValueError('浏览历史分词失败。')
        start=0
        while (end:=icu.ubrk_next(iterator))!=-1:
            # Word statuses 0..99 are whitespace, symbols and punctuation.
            yield raw[start*2:end*2].decode('utf-16-le'), icu.ubrk_getRuleStatus(iterator)>=100
            start=end
    try:
        yield segments
    finally:
        icu.ubrk_close(iterator)


@contextmanager
def matcher(query):
    with _segmenter() as segments:
        prefixes, phrases = [], []
        phrase = None
        for token,is_word in segments(query.lower()):
            if is_word:
                (prefixes if phrase is None else phrase).append(token)
            elif token[0] in _QUOTES:
                if phrase is None:
                    phrase=[]
                    phrases.append(phrase)
                else:
                    phrase=None
        phrases = [p for p in phrases if p]
        terms = prefixes + [word for p in phrases for word in p]

        def matches(url,title):
            if not terms:
                return False
            fields=[url.lower()]
            if 'xn--' in fields[0]:
                try:
                    host=urlsplit(url).hostname or ''
                    fields.append(host.encode('ascii').decode('idna').lower())
                except (UnicodeError,ValueError):
                    pass
            fields.append(title.lower())
            folded=' '.join(fields)
            if any(term not in folded for term in terms):
                return False
            words=[token for field in fields for token,is_word in segments(field) if is_word]
            return (all(any(word.startswith(prefix) for word in words) for prefix in prefixes)
                    and all(any(words[i:i+len(p)]==p for i in range(len(words)-len(p)+1)) for p in phrases))
        yield matches
