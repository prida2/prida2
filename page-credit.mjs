// Keep the author credit attached when the game page is replaced during an update.
export function withWatermark(html) {
  const existing = /<script\b[^>]*\bsrc\s*=\s*["'](?:\.\/|\/)?watermark\.js(?:[?#][^"']*)?["']/i;
  if (existing.test(html)) return html;
  const script = '<script defer src="watermark.js"></script>';
  const head = html.search(/<\/head\s*>/i);
  return head < 0 ? html + script : html.slice(0, head) + script + '\n' + html.slice(head);
}
