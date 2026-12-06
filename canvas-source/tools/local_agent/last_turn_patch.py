"""Compose historical text patches using sparse original-line identities."""
from bisect import bisect_left
from difflib import SequenceMatcher
import re


def _split(pieces, position):
    """Split at a line offset without materializing untouched file contents."""
    if position < 0:
        return None
    left = []
    for index, piece in enumerate(pieces):
        if position == 0:
            return left, pieces[index:]
        count = 1 if isinstance(piece, str) else piece[1]
        if count is None or position < count:
            start = piece[0]
            left.append((start, position))
            return left, [(start + position, None if count is None else count - position)] + pieces[index + 1:]
        left.append(piece)
        position -= count
    return (left, []) if position == 0 else None


def compose(parts, path, adding=False, comparison_budget=None):
    # Kept local because the projection module delegates composition here.
    from .last_turn_diff import _parse, _line, _patch, _quoted

    budget = comparison_budget if comparison_budget is not None else [4000000]
    if budget[0] <= 0:
        return None
    parsed = [_parse(part) for part in parts]
    if any(hunks is None for hunks in parsed):
        return None
    for index, part in enumerate(parts):
        if re.search(r"^(?:GIT binary|Binary files|rename |copy |deleted file mode|old mode|new mode)", part, re.M):
            return None
        if len(re.findall(r"^diff --git ", part, re.M)) > 1:
            return None
        if "new file mode " in part and (index > 0 or not adding):
            return None
    current, known = ([] if adding else [(0, None)]), {}
    for hunks in parsed:
        delta, previous_end = 0, 0
        for hunk in hunks:
            start = hunk["old"] - 1 if hunk["old_count"] else hunk["old"]
            if start < previous_end or hunk["new"] != start + delta + (1 if hunk["new_count"] else 0):
                return None
            previous_end = start + hunk["old_count"]
            split = _split(current, start + delta)
            if split is None:
                return None
            before, remaining = split
            split = _split(remaining, hunk["old_count"])
            if split is None:
                return None
            removed, after = split
            tokens = []
            for piece in removed:
                if isinstance(piece, str):
                    tokens.append(piece)
                else:
                    tokens.extend(range(piece[0], piece[0] + piece[1]))
            output, consumed = [], 0
            for tag, content in hunk["lines"]:
                if tag == "+":
                    output.append(content)
                    continue
                token = tokens[consumed]
                consumed += 1
                if isinstance(token, int):
                    if token in known and known[token] != content:
                        return None
                    known[token] = content
                elif token != content:
                    return None
                if tag == " ":
                    output.append((token, 1) if isinstance(token, int) else token)
            current = before + output + after
            delta += hunk["new_count"] - hunk["old_count"]
    if adding:
        if any(not isinstance(piece, str) for piece in current):
            return None
        return _patch(path, {"kind": "add", "diff": "".join(current)})

    # Unknown unchanged spans divide independently provable regions. Compare
    # actual known text inside each region so an edit and its inverse cancel.
    keys = sorted(known)
    old_offset, new_offset, pending, result = 0, 0, [], []

    def flush(end):
        nonlocal old_offset, new_offset, pending
        first, last = bisect_left(keys, old_offset), bisect_left(keys, end)
        if end < old_offset or last - first != end - old_offset:
            return False
        original = [known[key] for key in keys[first:last]]
        common = 0
        while common < min(len(original), len(pending)) and original[common] == pending[common]:
            common += 1
        suffix = 0
        while suffix < min(len(original), len(pending)) - common and original[-suffix - 1] == pending[-suffix - 1]:
            suffix += 1
        # Context can be much larger than the actual edit. Trim it in linear
        # time before matching, while retaining three lines on either side.
        trim = max(0, common - 3)
        tail = max(0, suffix - 3)
        before = original[trim:len(original) - tail]
        after = pending[trim:len(pending) - tail]
        comparison_work = len(before) * len(after)
        if comparison_work > budget[0]:
            budget[0] = 0
            return False  # Keep ordered fragments rather than block snapshot reads.
        budget[0] -= comparison_work
        for group in SequenceMatcher(None, before, after, autojunk=False).get_grouped_opcodes(3):
            a, b, c, d = group[0][1], group[-1][2], group[0][3], group[-1][4]
            result.append(f"@@ -{old_offset + trim + a + (1 if b > a else 0)},{b-a} +{new_offset + trim + c + (1 if d > c else 0)},{d-c} @@\n")
            for tag, a, b, c, d in group:
                if tag in {"equal", "replace", "delete"}:
                    result.extend(_line(" " if tag == "equal" else "-", line) for line in before[a:b])
                if tag in {"replace", "insert"}:
                    result.extend(_line("+", line) for line in after[c:d])
        old_offset, new_offset, pending = end, new_offset + len(pending), []
        return True

    for piece in current:
        if isinstance(piece, str):
            pending.append(piece)
            continue
        start, count = piece
        end = None if count is None else start + count
        key_index = bisect_left(keys, start)
        position = start
        while end is None or position < end:
            next_known = keys[key_index] if key_index < len(keys) else None
            if next_known == position:
                pending.append(known[position])
                position += 1
                key_index += 1
                continue
            unknown_end = end if next_known is None else next_known if end is None else min(end, next_known)
            if not flush(position):
                return None
            if unknown_end is None:
                old = _quoted("a/" + path)
                new = _quoted("b/" + path)
                return f"diff --git {old} {new}\n--- {old}\n+++ {new}\n" + "".join(result) if result else ""
            new_offset += unknown_end - position
            old_offset = position = unknown_end
    return None  # An ordinary update must retain its unknown original tail.
