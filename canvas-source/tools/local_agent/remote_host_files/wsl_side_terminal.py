"""Count completed PTY input lines without recording the contents of hidden input."""


class SideTerminalInputs:
    def __init__(self):
        self.items = {}

    def observe(self, projection, event):
        method, params = event.get('method'), event.get('params') or {}
        if method == 'turn/completed':
            self.items.clear()
            return
        item = params.get('item') or {}
        key = str(params.get('turnId')) + ':' + str(params.get('itemId') or item.get('id'))
        if method == 'item/completed':
            self.items.pop(key, None)
        if method != 'item/commandExecution/terminalInteraction':
            return
        tool = next((row for row in projection['tools'] if row['id'] == key and row['kind'] == 'commandExecution'), None)
        text = params.get('stdin')
        if tool is None or not isinstance(text, str) or not text or key not in self.items and len(self.items) >= 64:
            return
        # The native event carries no TTY echo flag. Store only whitespace/non-whitespace
        # markers for handling backspace, never the characters or a guess based on stdout.
        markers = self.items.setdefault(key, bytearray())
        if len(text) > 16384:
            self.items[key] = None
            return
        for char in text:
            if char in '\r\n':
                if markers and any(markers):
                    tool['terminal_input_count'] = tool.get('terminal_input_count', 0) + 1
                markers = bytearray()
            elif char == '\x03':
                markers = bytearray()
            elif markers is not None:
                if char in '\b\x7f':
                    del markers[-1:]
                elif char.isprintable() and len(markers) < 1024:
                    markers.append(not char.isspace())
                else:
                    markers = None
        self.items[key] = markers
