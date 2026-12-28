// Reads the text of a PDF on the phone itself (the file is not uploaded). Loaded only when needed.
export async function pdfText(file: File): Promise<string> {
  if (file.size > 15 * 1024 * 1024) throw new Error('That PDF is larger than 15 MB. Enter the details manually.');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const lines: string[] = [];
  for (let n = 1; n <= Math.min(doc.numPages, 25); n++) {
    const items = (await (await doc.getPage(n)).getTextContent()).items as { str: string; transform: number[] }[];
    // Put words that share a height back on one line, left to right, so table rows keep label and date together.
    const rows: { y: number; cells: { x: number; s: string }[] }[] = [];
    for (const it of items) {
      if (!it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 3);
      if (!row) rows.push((row = { y, cells: [] }));
      row.cells.push({ x, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) lines.push(r.cells.sort((a, b) => a.x - b.x).map((c) => c.s).join(' '));
  }
  const text = lines.join('\n').slice(0, 60_000);
  if (text.replace(/\s/g, '').length < 40) throw new Error('No text could be read (it looks like a scanned image). Enter the details manually.');
  return text;
}
