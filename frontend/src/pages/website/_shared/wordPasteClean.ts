// Website Blog - cleans Microsoft Word's clipboard HTML before the rich-text editor parses it
// (rich-text-editor.tsx's `editorProps.transformPastedHTML`). Word's own table/list/formatting
// markup is already handled correctly once it reaches TipTap: @tiptap/extension-table's node specs
// parse real <table>/<tr>/<th>/<td> natively (the actual fix for tables turning into flattened
// paragraphs), and the Bold/Italic marks' own parseHTML rules already recognise an inline
// `style="font-weight:bold"` / `font-style:italic` span the way Word expresses them - this function
// does NOT need to convert those itself. What it DOES need to remove is the surrounding cruft Word
// adds that was never part of the article: <style>/<xml>/Office-namespaced elements and comments
// (including conditional comments), and paragraphs that carry no real content at all (only
// whitespace, a non-breaking space, or a lone backslash artifact). It never touches a table, list,
// heading, link or any paragraph that has actual text - only confirmed, content-free noise.

const NOISE_TEXT = /^[\s ]*\\?[\s ]*$/;
const OFFICE_NS_TAG = /^(o|w|v|m):/i;

/** True for a leaf element whose entire text is whitespace, a non-breaking space, or just "\". */
function isNoiseLeaf(el: Element): boolean {
  if (el.children.length > 0) return false;
  return NOISE_TEXT.test(el.textContent || '');
}

/**
 * @param html Raw clipboard HTML (already decided to be HTML, not plain text, by the caller).
 * @returns Cleaned HTML, structurally unchanged except for the noise described above.
 */
export function cleanWordPasteHtml(html: string): string {
  if (!html) return html;
  // Comments - including Word's "<!--[if gte mso 9]><xml>...</xml><![endif]-->" blocks - are
  // simplest to remove as text before DOM-parsing (a DOM walk would need to special-case comment
  // nodes and anything they wrap, for no benefit: none of it is ever real article content).
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  if (!/<[a-z][\s\S]*>/i.test(withoutComments)) return withoutComments;

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(withoutComments, 'text/html');
  } catch {
    return withoutComments;
  }

  doc.querySelectorAll('style, xml, script, link, meta').forEach((el) => el.remove());
  // Office namespace elements (<o:p>, <w:sdt>, <v:shape>, ...): the HTML parser keeps the literal
  // "prefix:local" tag name, which is never a real HTML element.
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    if (OFFICE_NS_TAG.test(el.tagName)) el.remove();
  }

  // Content-free paragraphs/spans/divs/inline-formatting wrappers (Word's spacer and
  // list-continuation artifacts) - removed bottom-up, so a block left empty by removing its own
  // noise-only children is then removed too on the next pass. Table cells/rows/lists themselves are
  // never in this selector - an empty <td> is a normal, structurally required cell, not noise.
  let changed = true;
  while (changed) {
    changed = false;
    for (const el of Array.from(doc.body.querySelectorAll('p, div, span, li, b, strong, em, i, u'))) {
      if (isNoiseLeaf(el) && el.textContent !== null) {
        // A leaf with no children: genuinely nothing to keep. A list item never disappears though
        // its text might - an empty <li> is left as an intentional blank list entry, not removed.
        if (el.tagName.toLowerCase() !== 'li') {
          el.remove();
          changed = true;
        }
      }
    }
  }

  return doc.body.innerHTML;
}
