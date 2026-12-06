(function (root) {
  'use strict';

  let preparation=null,lexInline=null,markedLibrary=null;
  const metadataFields=new WeakMap();
  function prepare() {
    if(!root.ChatFileFrontmatter || !root.ChatFileEntities || !root.ChatFileMathRenderer || !root.ChatFileMermaidRenderer)throw new Error('Markdown 组件尚未加载，请刷新后重试。');
    if(!preparation)preparation=import('/static/vendor/notebook/marked/18.1.0/lib/marked.esm.js').then(module=>{markedLibrary=module;lexInline=value=>module.Lexer.lexInline(value);}).catch(error=>{preparation=null;throw error;});
    return preparation;
  }
  function metadataField(lib) {
    if(!metadataFields.has(lib))metadataFields.set(lib,root.ChatFileFrontmatter.create(lib));
    return metadataFields.get(lib);
  }
  function metadata(lib,state) {return metadataFields.get(lib)?.metadata(state)??null;}

  // Decorations never serialize DOM or own a document, history, save timer or grant.
  function extensions(options) {
    const { lib, onLink } = options;
    const { Decoration, ViewPlugin, EditorView, syntaxTree } = lib;
    const hidden = Decoration.replace({});

    const decodeLink=lexInline?root.ChatFileEntities.createDecoder(root.document):null;
    function destination(value, autolink) {
      let reference;
      if (lexInline) {
        const token=lexInline(autolink?`<${value}>`:`[link](${value})`)[0];
        if(token?.type!=='link'||typeof token.href!=='string')return null;
        reference=decodeLink(token.href);
      } else {
        reference = value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1) : value;
      reference = reference.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, '$1');
      reference = reference.replace(/&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]+);/g, entity => {
        const element = document.createElement('textarea');
        element.innerHTML = entity;
        return element.value;
      });
      }
      if (/[\u0000-\u001f\u007f]/.test(reference)) return null;
      if (/^[A-Za-z][\w+.-]*:/.test(reference) && !/^(?:https?|mailto|xmpp|file):/i.test(reference) &&
          !/^[A-Za-z]:[\\/]/.test(reference)) return null;
      return reference;
    }

    function selected(view, node) {
      return view.composing || (view.hasFocus && view.state.selection.ranges.some(
        range => range.from < node.to && range.to > node.from));
    }

    function build(view) {
      const { doc } = view.state;
      const ranges = [], seen = new Set();
      function add(decoration, from, to, kind) {
        if (from > to || (from === to && !kind.startsWith('line-'))) return;
        const key = `${kind}:${from}:${to}`;
        if (!seen.has(key)) {
          seen.add(key);
          ranges.push(decoration.range(from, to));
        }
      }
      function hide(from, to) { add(hidden, from, to, 'hide'); }
      function mark(node, name) {
        add(Decoration.mark({ class: `wb-md-${name}` }), node.from, node.to, name);
      }
      function line(position, name, attributes) {
        const from = doc.lineAt(position).from;
        add(Decoration.line({ class: `wb-md-${name}`, attributes }), from, from, `line-${name}`);
      }
      function lines(node, name) {
        // Only touch visible lines, even when their containing fence/table is large.
        for (const visible of view.visibleRanges) {
          const start = Math.max(node.from, visible.from), end = Math.min(node.to, visible.to);
          if (start > end) continue;
          let current = doc.lineAt(start);
          while (current.from <= end) {
            line(current.from, name);
            if (current.to >= end || current.number === doc.lines) break;
            current = doc.line(current.number + 1);
          }
        }
      }
      function header(view, node) {
        let end = node.to;
        if (doc.sliceString(end, end + 1) === ' ') end++;
        const reveal = view.composing || (view.hasFocus && view.state.selection.ranges.some(range =>
          range.empty ? range.head >= node.from && range.head <= end :
            range.from < node.to && range.to > node.from));
        if (!reveal) hide(node.from, end);
      }
      function fence(node) {
        const marks = node.getChildren('CodeMark');
        if (marks.length !== 2) return;
        const first = doc.lineAt(marks[0].from), last = doc.lineAt(marks[1].from);
        if (last.number <= first.number) return;
        lines(node, 'fenced-code');
        for (const edge of [first, last]) {
          line(edge.from, 'fence');
          if (!view.composing) hide(edge.from, edge.to);
        }
        if (first.number + 1 < last.number) {
          const info = node.getChild('CodeInfo');
          const language = info ? doc.sliceString(info.from, info.to) : '';
          line(doc.line(first.number + 1).from, 'code-start', { 'data-language': language });
          line(doc.line(last.number - 1).from, 'code-end');
        }
      }
      for (const visible of view.visibleRanges) {
        syntaxTree(view.state).iterate({ from: visible.from, to: visible.to, enter(ref) {
          const node = ref.node, parent = node.parent;
          const name = node.name;
          if (/^(ATX|Setext)Heading[1-6]$/.test(name)) line(node.from, `heading-${name.slice(-1)}`);
          if (name === 'HeaderMark') header(view, node);
          if (name === 'StrongEmphasis') mark(node, 'strong');
          if (name === 'Emphasis') mark(node, 'emphasis');
          if (name === 'Strikethrough') mark(node, 'strike');
          if (name === 'InlineCode') mark(node, 'inline-code');
          if ((name === 'EmphasisMark' || name === 'StrikethroughMark' ||
              (name === 'CodeMark' && parent?.name === 'InlineCode')) && !selected(view, parent)) {
            hide(node.from, node.to);
          }
          if (name === 'Link' && node.getChild('URL') && !node.getChild('LinkTitle')) mark(node, 'link');
          const searchSelectedURL = parent?.name === 'Link' && lib.searchPanelOpen(view.state) &&
            view.state.selection.ranges.some(range => !range.empty && range.from < (parent.getChild('URL')?.to ?? 0) &&
              range.to > (parent.getChild('URL')?.from ?? doc.length));
          if ((name === 'LinkMark' || name === 'URL') && parent?.name === 'Link' &&
              parent.getChild('URL') && !parent.getChild('LinkTitle') && !selected(view, parent) && !searchSelectedURL) {
            hide(node.from, node.to);
          }
          if (name === 'LinkMark' && parent?.name === 'Autolink' && !selected(view, parent)) hide(node.from, node.to);
          if (name === 'Autolink') mark(node, 'link');
          if (name === 'QuoteMark' || name === 'Blockquote') {
            let depth = 0;
            for (let ancestor = name === 'Blockquote' ? node : parent; ancestor; ancestor = ancestor.parent) if (ancestor.name === 'Blockquote') depth++;
            if (depth === 1) {
              if (name === 'Blockquote') lines(node, 'quote');
              else {
                const end = /^[ \t]$/.test(doc.sliceString(node.to, node.to + 1)) ? node.to + 1 : node.to;
                if (!view.composing) hide(node.from, end);
              }
            }
          }
          if ((name === 'BulletList' || name === 'OrderedList') && parent?.name !== 'ListItem') lines(node, 'list-item');
          if (name === 'HorizontalRule') {
            line(node.from, 'rule');
            if (!view.composing) hide(node.from, node.to);
          }
          if (name === 'FencedCode') fence(node);
          if (name === 'TableHeader' || name === 'TableRow') line(node.from, name === 'TableHeader' ? 'table-header' : 'table-row');
          if (name === 'TableCell') {
            // Keep inter-pipe whitespace inside the flex cell. Anonymous text
            // siblings make Chromium move an end-of-cell caret past that space.
            const from = node.prevSibling?.name === 'TableDelimiter' ? node.prevSibling.to : node.from;
            const to = node.nextSibling?.name === 'TableDelimiter' ? node.nextSibling.from : node.to;
            add(Decoration.mark({ class: 'wb-md-table-cell' }), from, to, 'table-cell');
          }
          if (name === 'TableDelimiter') {
            if (parent?.name === 'Table') line(node.from, 'table-separator');
            if (!view.composing) hide(node.from, node.to);
          }
        } });
      }
      return Decoration.set(ranges, true);
    }

    const plugin = ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = build(view); }
      update(update) {
        if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged ||
            syntaxTree(update.startState) !== syntaxTree(update.state) ||
            lib.searchPanelOpen(update.startState) !== lib.searchPanelOpen(update.state)) this.decorations = build(update.view);
      }
    }, { decorations: value => value.decorations });

    const click = EditorView.domEventHandlers({ click(event, view) {
      if (!onLink || !event.isTrusted || event.button !== 0 || event.detail !== 1 ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          view.state.selection.ranges.some(range => !range.empty)) return false;
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (position === null) return false;
      let node;
      for (const side of [-1, 1]) {
        node = syntaxTree(view.state).resolveInner(position, side);
        while (node && node.name !== 'Link' && node.name !== 'Autolink') node = node.parent;
        if (node) break;
      }
      const url = node?.getChild('URL');
      if (!url) return false;
      const reference = destination(view.state.doc.sliceString(url.from, url.to), node.name === 'Autolink');
      if (reference === null) return false;
      // The caller resolves this source reference using its existing host/grant.
      event.preventDefault();
      onLink(reference, { from: node.from, to: node.to });
      return true;
    } });

    const uiFont = 'var(--studio-font, system-ui)';
    const codeFont = 'var(--studio-code-font, var(--font-code-family, ui-monospace, Consolas, monospace))';
    const textColor = 'var(--color-text, var(--chat-text))';
    const theme = EditorView.theme({
      '&.wb-md-rich-editor': { backgroundColor: 'transparent', color: textColor, fontFamily: uiFont, fontWeight: 'var(--font-ui-weight,430)' },
      '&.wb-md-rich-editor .cm-scroller': { boxSizing: 'border-box', fontFamily: uiFont, fontSize: 'var(--font-ui-size,14px)', lineHeight: '1.5', padding: '0 16px 64px' },
      '&.wb-md-rich-editor .cm-content': { padding: '0', minHeight: '100%', minInlineSize: '0', caretColor: textColor },
      '.cm-line': { padding: '2px 0' },
      '.cm-gutters': { display: 'none' },
      '&.wb-md-rich-editor .cm-activeLine': { backgroundColor: 'transparent' },
      '.cm-cursor': { borderLeftWidth: '2px', borderLeftColor: textColor },
      '.cm-selectionLayer .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--color-text, var(--chat-text)) 14%, transparent)' },
      '.wb-md-heading-1': { fontSize: 'var(--file-editor-heading-font-size,24px)', fontWeight: '500', color: textColor },
      '.wb-md-heading-2': { fontSize: 'var(--file-editor-heading-font-size,18px)', fontWeight: '500', color: textColor },
      '.wb-md-heading-3': { fontSize: 'var(--file-editor-heading-font-size,18px)', fontWeight: '500', color: textColor },
      '.wb-md-heading-4, .wb-md-heading-5, .wb-md-heading-6': { fontSize: 'var(--file-editor-heading-font-size,var(--font-ui-size,14px))', fontWeight: '500', color: textColor },
      '.wb-md-strong': { fontWeight: '600' },
      '.wb-md-emphasis': { fontStyle: 'italic' },
      '.wb-md-strike': { textDecoration: 'line-through' },
      '.wb-md-inline-code': { fontFamily: codeFont, backgroundColor: 'var(--color-codex-editor-inline-code-background,var(--chat-panel-2,var(--chat-soft)))', color: 'var(--color-codex-editor-inline-code-foreground,var(--chat-text))' },
      '.wb-md-link': { color: 'var(--color-text-info,var(--studio-semantic-info,var(--studio-accent)))', textDecoration: 'underline', cursor: 'var(--cursor-interaction,pointer)' },
      '.wb-md-quote': { borderInlineStart: '4px solid var(--color-border,var(--chat-line))', paddingInlineStart: '12px', color: 'var(--color-text-secondary,var(--chat-muted))' },
      '.wb-md-list-item': { paddingLeft: '12px' },
      '.wb-md-rule': { background: 'linear-gradient(var(--color-border-strong,var(--chat-line-2)),var(--color-border-strong,var(--chat-line-2))) center / 100% 1px no-repeat' },
      '.wb-md-fenced-code': { boxSizing: 'border-box', fontFamily: codeFont, fontSize: 'var(--font-code-size,12px)', backgroundColor: 'color-mix(in srgb, var(--color-background-secondary-soft-alpha,var(--chat-soft)) 10%, transparent)', paddingInline: '12px' },
      '.wb-md-fenced-code span:not(.cm-searchMatch)': { backgroundColor: 'transparent' },
      '.wb-md-fence, .wb-md-table-separator': { fontSize: '0', lineHeight: '0', minHeight: '0', padding: '0', border: '0' },
      '.wb-md-code-start': { borderStartStartRadius: 'var(--radius-lg,12.5px)', borderStartEndRadius: 'var(--radius-lg,12.5px)', paddingInlineEnd: '64px', position: 'relative' },
      '.wb-md-code-start:before': { content: 'attr(data-language)', position: 'absolute', insetBlockStart: '8px', insetInlineEnd: '12px', fontFamily: uiFont, fontSize: '12px', color: 'var(--color-text-secondary,var(--chat-muted))' },
      '.wb-md-code-end': { borderEndStartRadius: 'var(--radius-lg,12.5px)', borderEndEndRadius: 'var(--radius-lg,12.5px)' },
      '.wb-md-table-header, .wb-md-table-row': { display: 'flex', padding: '0' },
      '.wb-md-table-row': { borderBlockStart: '1px solid var(--color-border-subtle,var(--chat-line))' },
      '.wb-md-table-header': { fontWeight: '600' },
      '.wb-md-table-cell': { flex: '1 1 0', minInlineSize: '0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: '8px 12px' }
    });
    const widgets=lexInline?[metadataField(lib).extension,...root.ChatFileEntities.extensions({lib,lexInline}),...root.ChatFileMathRenderer.extensions(lib),...root.ChatFileMermaidRenderer.extensions(lib)]:[];
    return [widgets, plugin, click, theme, EditorView.editorAttributes.of({ class: 'wb-md-rich-editor' }), EditorView.lineWrapping];
  }

  function images(options) {
    if(!markedLibrary || !root.ChatFileMarkdownImages)throw new Error('Markdown 图片组件尚未加载，请刷新后重试。');
    return root.ChatFileMarkdownImages.create({...options,marked:markedLibrary});
  }
  root.ChatFileMarkdownEditor = Object.freeze({ extensions, prepare, metadata, images });
})(typeof window === 'undefined' ? globalThis : window);
