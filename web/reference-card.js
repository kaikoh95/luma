// Contract 5.3, in the page: the picker, the chip and the preview of a reference. Nothing is kept between two
// openings, and what one opening holds goes when the element it was opened from leaves the document.
import {authorName, button, element, linkStyle, sizeText} from './request-card.js';
import {searchField} from './search-field.js';
import {createList} from './list-window.js';

const facts = hit => [hit.reference.kind, hit.archived && 'Archived', hit.published && 'Published', hit.universe && `Universe: ${hit.universe}`]
  .filter(Boolean).join(' · ');

// Where the person was: focus, caret and the scroll of every box around it.
function place(document, returnTo) {
  const view = document.defaultView;
  const focused = returnTo ?? document.activeElement;
  const caret = typeof focused?.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null;
  const selection = view.getSelection();
  const range = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  const scrolled = [];
  for (let node = focused; node; node = node.parentElement) if (node.scrollTop || node.scrollLeft) scrolled.push([node, node.scrollTop, node.scrollLeft]);
  const [x, y] = [view.scrollX, view.scrollY];
  return () => {
    if (focused?.isConnected) {
      focused.focus({preventScroll: true});
      if (caret) focused.setSelectionRange(...caret);
      else if (range && focused.contains(range.startContainer)) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
    for (const [node, top, left] of scrolled) { node.scrollTop = top; node.scrollLeft = left; }
    view.scrollTo(x, y);
  };
}

function dialog(document, label, from, onClose) {
  linkStyle(document);
  const restore = place(document, from);
  const node = element(document, 'dialog', 'luma-reference');
  node.setAttribute('aria-label', label);
  const body = element(document, 'div');
  let closed = false;
  const watcher = from && new document.defaultView.MutationObserver(() => { if (!from.isConnected) close(); });
  const close = () => {
    if (closed) return;
    closed = true;
    watcher?.disconnect();
    onClose?.();
    node.close();
    node.remove();
    restore();
  };
  node.addEventListener('cancel', event => { event.preventDefault(); close(); });
  node.append(button(document, 'Close', close), body);
  document.body.append(node);
  node.showModal();
  watcher?.observe(document, {childList: true, subtree: true});
  return {node, body, close, closed: () => closed};
}

function results(host, {page, onPick}) {
  const document = host.ownerDocument;
  return createList(host, {
    label: 'References', height: 56, empty: 'Nothing found', key: hit => `${hit.reference.kind}:${hit.reference.id}`, page,
    row: hit => {
      const row = button(document, undefined, () => onPick(hit.reference));
      row.classList.add('luma-reference-row');
      row.append(element(document, 'strong', '', hit.title), element(document, 'span', '', facts(hit)));
      return row;
    }
  });
}

export function picker({client, anchor, kinds, onPick}) {
  const document = anchor.ownerDocument;
  let open = null;
  const close = () => open?.close();
  return {
    close,
    open(query = '') {
      close();
      let list, field;
      open = dialog(document, 'Choose a reference', anchor, () => { field?.dispose(); list?.dispose(); open = null; });
      const shown = open;
      // The list is made after the field, so that the field stands above it.
      field = searchField({label: 'Search references', search: text => { query = text; return list.search(text); }, show: () => {}});
      shown.body.append(field.element);
      list = results(shown.body, {
        page: async ({cursor, query: asked, signal}) => {
          try {
            const answer = await client.call('references.search', {query: asked, kinds, cursor, limit: 25}, {signal});
            return {items: answer.items, next: answer.cursor};
          } catch (error) {
            if (error.code === 'closed') shown.close();
            throw error;
          }
        },
        onPick: reference => { shown.close(); onPick(reference); }
      });
      const input = field.element.querySelector('input');
      input.value = query;
      input.focus();
      list.search(query).catch(() => {});
    }
  };
}

export function preview(reference, {client, go, returnTo}) {
  const document = returnTo?.ownerDocument ?? globalThis.document;
  let list = null;
  const shown = dialog(document, 'Preview', returnTo ?? document.activeElement, () => list?.dispose());
  const say = text => shown.body.replaceChildren(element(document, 'p', '', text));

  const show = async wanted => {
    say('Loading…');
    let found;
    try { found = await client.call('references.resolve', {reference: wanted, body: true}); }
    catch (error) {
      if (error.code === 'closed') shown.close();
      else if (!shown.closed()) say('Luma could not read this item. Try again.');
      return;
    }
    if (shown.closed()) return;
    if (found.state === 'ambiguous') {
      say('More than one item fits this name. Which one do you mean?');
      list = results(shown.body, {
        page: async () => ({items: found.candidates, next: null}),
        onPick: picked => { list.dispose(); list = null; show(picked); }
      });
      list.search('').catch(() => {});
      return;
    }
    const hit = found.item;
    if (found.state === 'not_found' || !hit) return say('This item is not available');
    shown.body.replaceChildren(...[
      found.state === 'older' && element(document, 'p', 'luma-reference-note', 'An older version. Title and author are those of today'),
      element(document, 'h2', '', hit.title),
      element(document, 'p', '', `${facts(hit)} · ${sizeText(hit.bytes)}`),
      element(document, 'p', '', `Author: ${authorName(hit.author)}`),
      hit.draftedBy && element(document, 'p', '', `Drafted by: ${authorName(hit.draftedBy)}`),
      element(document, 'div', 'luma-card-quote', found.body?.text ?? found.body?.transcript ?? hit.line),
      go && button(document, 'Open', () => { shown.close(); go(hit.reference, hit); })
    ].filter(Boolean));
  };
  show(reference);
  return shown.close;
}

export function chip(reference, {client, go}) {
  const {document} = globalThis;
  linkStyle(document);
  const made = button(document, reference.label ?? reference.kind, () => preview(reference, {client, go, returnTo: made}));
  made.classList.add('luma-reference-chip');
  return made;
}
