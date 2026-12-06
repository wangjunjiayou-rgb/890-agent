"""Quick-open's IGNORE_CASE matcher and result ordering, checked against UN1G.

No filesystem access, dependencies, authorization, scanning or product endpoint.
Offsets and tie-breaks use JavaScript UTF-16 units, not Python codepoint indexes.
"""
from __future__ import annotations

import heapq


_JS_SPACE = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'


def _units(text):
    raw = text.encode('utf-16-le', errors='surrogatepass')
    return ''.join(chr(raw[index] | raw[index + 1] << 8) for index in range(0, len(raw), 2))


def _string_lower(units):
    # String.toLowerCase sees complete characters; name[i] in the matcher sees
    # single UTF-16 units. Only the native long-pattern fallback uses the former.
    text = units.encode('utf-16-le', errors='surrogatepass').decode('utf-16-le', errors='surrogatepass')
    return _units(text.lower())


def _upper(char):
    return char.upper() == char and char.lower() != char


def _lower(char):
    return char.lower() == char and char.upper() != char


def _digit(char):
    return '0' <= char <= '9'


def _alpha(char):
    return 'a' <= char <= 'z' or 'A' <= char <= 'Z' or _digit(char)


def _boundary(name, index):
    if index < 0 or index >= len(name) or not _alpha(name[index]):
        return False
    if index == 0:
        return True
    char, previous = name[index], name[index - 1]
    return not _alpha(previous) or (
        not _upper(previous) or index + 1 < len(name) and _lower(name[index + 1])
        if _upper(char) else _digit(char))


def _merge(reversed_fragments, start, length):
    if reversed_fragments and reversed_fragments[-1][0] == start + length:
        reversed_fragments[-1] = (start, reversed_fragments[-1][1])
    else:
        reversed_fragments.append((start, start + length))
    return reversed_fragments


class _Pattern:
    """The only native mode used by quick-open is IGNORE_CASE."""

    def __init__(self, pattern):
        self.pattern = pattern[:-2] if pattern.endswith('* ') else pattern
        self.small = [_lower(char) for char in self.pattern]
        self.capital = [_upper(char) for char in self.pattern]
        self.separators = [not char.strip(_JS_SPACE) or char in '_-:+./\\' for char in self.pattern]
        self.lower = [char.lower() for char in self.pattern]
        self.upper = [char.upper() for char in self.pattern]
        self.meaningful = [index for index, char in enumerate(self.pattern) if char not in '* ']
        seen = mixed = False
        for index, char in enumerate(self.pattern):
            if seen and self.capital[index]:
                mixed = True
            if char not in '* ':
                seen = True
        self.mixed = any(self.small) and mixed
        self.has_dot = '.' in self.pattern
        self.failed = set()

    def is_char(self, index, char):
        return 0 <= index < len(self.pattern) and self.pattern[index] == char

    def wildcard(self, index):
        return 0 <= index < len(self.pattern) and self.pattern[index] in '* '

    def equals(self, index, char):
        return self.pattern[index] == char or self.lower[index] == char or self.upper[index] == char

    def occurrence(self, name, start, index):
        word_only = not self.is_char(index - 1, '*') and not self.separators[index]
        if word_only and self.mixed and self.small[index] and not (index > 0 and self.separators[index - 1]):
            return -1
        for at in range(start, len(name)):
            if name[at] in (self.upper[index], self.lower[index]):
                if not word_only or not _alpha(self.pattern[index]) or _boundary(name, at):
                    return at
        return -1

    def special(self, name, start, at, index):
        if at < 0 or self.has_dot and not self.is_char(index - 1, '.') and '.' in name[start:at]:
            return -1
        return at

    def fragment_length(self, name, index, at):
        if at >= len(name) or not self.equals(index, name[at]):
            return 0
        length = 1
        while at + length < len(name) and index + length < len(self.pattern):
            if not self.equals(index + length, name[at + length]):
                if _digit(self.pattern[index + length]) and _digit(self.pattern[index + length - 1]) and _digit(name[at + length]):
                    return 0
                break
            length += 1
        return length

    def inside(self, name, index, at, length):
        middle = self.is_char(index - 1, '*') and not self.wildcard(index + 1) and _alpha(name[at]) and not _boundary(name, at)
        minimum = 3 if middle else 1
        for size in range(minimum, length):
            if self.capital[index + size] and self.pattern[index + size] != name[at + size]:
                # Native improveCamelHumps uses indexOfWordStart even after '*'.
                next_at = self.word_start(name, index + size, at + size)
                tail = self.walk(name, index + size, next_at)
                if tail is not None:
                    return _merge(tail, at, size)
        if index + length >= len(self.pattern):
            return [(at, at + length)]
        size = length
        while size >= minimum or size > 0 and self.wildcard(index + size):
            if self.wildcard(index + size):
                tail = self.walk(name, index + size, at + size)
            else:
                next_at = self.special(name, at + size, self.occurrence(name, at + size + 1, index + size), index + size)
                tail = self.skipping(name, index + size, next_at, False) if next_at >= 0 else None
            if tail is not None:
                return _merge(tail, at, size)
            size -= 1
        return None

    def word_start(self, name, index, start):
        if start >= len(name) or self.mixed and self.small[index] and not (index > 0 and self.separators[index - 1]):
            return -1
        for at in range(start, len(name)):
            if name[at] in (self.upper[index], self.lower[index]) and (not _alpha(self.pattern[index]) or _boundary(name, at)):
                return at
        return -1

    def skipping(self, name, index, at, after_wildcard):
        if at < 0:
            return None
        key = (index, at, after_wildcard)
        if key in self.failed:
            return None
        longest = 0
        while at >= 0:
            plausible = not self.capital[index] or _upper(name[at]) or _boundary(name, at) or not self.mixed
            length = self.fragment_length(name, index, at) if plausible else 0
            if length > longest or at + length == len(name) and self.pattern.endswith(' '):
                middle = self.is_char(index - 1, '*') and not self.wildcard(index + 1) and _alpha(name[at]) and not _boundary(name, at)
                if not middle:
                    longest = length
                result = self.inside(name, index, at, length)
                if result is not None:
                    return result
            next_at = self.occurrence(name, at + 1, index)
            at = next_at if after_wildcard else self.special(name, at + 1, next_at, index)
        self.failed.add(key)
        return None

    def walk(self, name, index, at):
        if at < 0:
            return None
        if not self.wildcard(index):
            if index == len(self.pattern):
                return []
            length = self.fragment_length(name, index, at)
            return self.inside(name, index, at, length) if length else None
        index += 1
        while True:
            if index == len(self.pattern):
                if self.pattern.endswith(' ') and at != len(name) and (index < 2 or not (self.capital[index - 2] or _digit(self.pattern[index - 2]))):
                    space = name.find(' ', at)
                    return [(space, space + 1)] if space >= 0 else None
                return []
            if not self.wildcard(index):
                break
            index += 1
        return self.skipping(name, index, self.occurrence(name, at, index), True)

    def match(self, name):
        if len(name) < len(self.meaningful):
            return None
        if len(self.pattern) > 100:
            plain = self.pattern.replace('*', '')
            if len(name) < len(plain):
                return None
            if self.is_char(0, '*'):
                at = _string_lower(name).find(_string_lower(plain))
                return [(at, at + len(plain))] if at >= 0 and at + len(plain) <= len(name) else None
            return [(0, len(plain))] if _string_lower(name[:len(plain)]) == _string_lower(plain) else None
        count = 0
        for at, char in enumerate(name):
            if count >= len(self.meaningful):
                break
            index = self.meaningful[count]
            if char in (self.lower[index], self.upper[index]):
                previous = len(self.pattern) - 2
                if (count == len(self.meaningful) - 1 and previous >= 0 and _alpha(self.pattern[previous + 1])
                        and not self.wildcard(previous) and (at == 0 or not self.equals(previous, name[at - 1]))
                        and not _boundary(name, at)):
                    continue
                count += 1
        if count < len(self.meaningful):
            return None
        self.failed.clear()
        result = self.walk(name, 0, 0)
        return list(reversed(result)) if result is not None else None

    def degree(self, name, fragments):
        if not fragments:
            return 0
        first = fragments[0][0]
        case_score = skipped = next_boundary = 0
        pattern_at = -1
        matched_upper = False
        for position, (start, end) in enumerate(fragments):
            for at in range(start, end):
                new_fragment = at == start and position != 0
                boundary = False
                while next_boundary <= at:
                    if next_boundary == at:
                        boundary = True
                    elif new_fragment:
                        skipped += 1
                    if next_boundary < len(name) and _digit(name[next_boundary]):
                        next_boundary += 1
                    else:
                        next_boundary += 1
                        while next_boundary < len(name) and not _boundary(name, next_boundary):
                            next_boundary += 1
                        if next_boundary >= len(name):
                            next_boundary = len(name) + 1
                char = name[at]
                pattern_at = next((index for index in range(pattern_at + 1, len(self.pattern))
                                   if self.pattern[index] in (char.lower(), char.upper())), -1)
                if pattern_at < 0:
                    break
                if boundary:
                    matched_upper = char == self.pattern[pattern_at] and self.capital[pattern_at]
                if new_fragment and boundary and self.small[pattern_at]:
                    case_score -= 10
                elif char == self.pattern[pattern_at]:
                    case_score += 50 if self.capital[pattern_at] else int(boundary)
                elif boundary or self.small[pattern_at] and matched_upper:
                    case_score -= 1
        separated = any(char in '/\\' for char in name[:first])
        word_start = first == 0 or _boundary(name, first) and not _boundary(name, first - 1)
        return (1000 * word_start + case_score - len(fragments) - 10 * skipped
                + 2 * (not separated) + (first == 0) + (fragments[-1][1] == len(name)))


def fuzzy_match(value, query):
    """Return the native score and UTF-16 highlight offsets for one string."""
    query = _units(query.strip(_JS_SPACE))
    if not query:
        return {'score': 0, 'fragments': None}
    name = _units(value)
    path_query = '/' in query or '\\' in query
    normalized = name.replace('/', '\0').replace('\\', '\0') if path_query else name
    main = '*' + query
    if path_query:
        main = main.replace('/', '*\0*').replace('\\', '*\0*')
    last_separator = max((query.rfind(char) for char in '/\\' if 0 <= query.rfind(char) < len(query) - 1), default=-1)
    basename = query[last_separator + 1:]
    patterns = [main] + ([basename] if path_query and query != basename else [])
    for text in patterns:
        pattern = _Pattern(text)
        fragments = pattern.match(normalized)
        if fragments is not None:
            degree = pattern.degree(normalized, fragments)
            if fragments and fragments[0][0] == 0:
                degree += 10000
            return {'score': max(1, 10 * degree - len(name)),
                    'fragments': [{'startOffset': start, 'endOffset': end} for start, end in fragments]}
    return {'score': 0, 'fragments': None}


def rank_candidates(candidates, query, limit=50):
    """Rank ALL already-authorized candidates, then retain the best limit.

    An empty query belongs to a separate recent-files flow. This function does
    not inspect files, enforce ignored paths or grant access to candidate paths.
    """
    if not query.strip(_JS_SPACE):
        return []

    def scored():
        for index, item in enumerate(candidates):
            if item['kind'] not in ('file', 'directory'):
                continue
            score = fuzzy_match(item['label'], query)['score']
            if score <= 0 and fuzzy_match(item['path'], query)['score'] <= 0:
                continue
            yield ((item['kind'] != 'file' or score == 0, -score, _units(item['label']), index), item)

    return [item for key, item in heapq.nsmallest(limit, scored(), key=lambda entry: entry[0])]
