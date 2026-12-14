export type TranslationRect = { x: number; y: number; width: number; height: number }

export function selectionAnchor(viewport: TranslationRect, selection: unknown, zoom: number): TranslationRect | null {
  if (!selection || typeof selection !== 'object' || !Number.isFinite(zoom) || zoom <= 0) return null
  const rect = selection as TranslationRect
  if (![rect.x, rect.y, rect.width, rect.height, viewport.x, viewport.y, viewport.width, viewport.height].every(Number.isFinite)) return null
  if (rect.width <= 0 || rect.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return null
  const x = Math.max(0, rect.x * zoom)
  const y = Math.max(0, rect.y * zoom)
  const right = Math.min(viewport.width, (rect.x + rect.width) * zoom)
  const bottom = Math.min(viewport.height, (rect.y + rect.height) * zoom)
  if (right <= x || bottom <= y) return null
  return { x: viewport.x + x, y: viewport.y + y, width: right - x, height: bottom - y }
}

// Use the actual live selection, never find-in-page (which selects a different
// occurrence of repeated text). A CSS Highlight retains the range while the
// native popover has keyboard focus, without changing the document's markup.
export function captureSelectionScript(key: string, expectedText: string): string {
  return `(() => {
    const key = ${JSON.stringify(key)};
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || selection.toString() !== ${JSON.stringify(expectedText)}) return null;
    const range = selection.getRangeAt(0).cloneRange();
    const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight);
    if (!rects.length || !globalThis.Highlight || !CSS.highlights) return null;
    CSS.highlights.set(key, new Highlight(range));
    const style = document.createElement('style');
    style.id = key;
    style.textContent = '::highlight(' + key + ') { background-color: #ffe66d; color: #151515; }';
    document.documentElement.append(style);
    const rect = rects[rects.length - 1];
    let x = rect.x, y = rect.y, current = window;
    try {
      while (current !== current.top) {
        const frame = current.frameElement;
        if (!frame) return { highlighted: true, rect: null };
        const bounds = frame.getBoundingClientRect();
        x += bounds.x + frame.clientLeft; y += bounds.y + frame.clientTop;
        current = current.parent;
      }
    } catch { return { highlighted: true, rect: null }; }
    return { highlighted: true, rect: { x, y, width: rect.width, height: rect.height } };
  })()`
}

export function clearSelectionScript(key: string): string {
  return `(() => { const key = ${JSON.stringify(key)}; globalThis.CSS?.highlights?.delete(key); document.getElementById(key)?.remove(); })()`
}
