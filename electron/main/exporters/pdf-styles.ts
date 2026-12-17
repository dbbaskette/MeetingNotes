// Chromium prints the margin boxes on every sheet, independently of the
// flowing article. A quoted CSS string must also be safe in an HTML style tag.
export function pdfStyles(title: string): string {
  const characters = Array.from(title);
  const shortTitle = characters.length > 64 ? characters.slice(0, 63).join('') + '…' : title;
  const runningTitle = Array.from(shortTitle, c => '\\' + c.codePointAt(0)!.toString(16) + ' ').join('');
  return `
    @page {
      size: A4;
      margin: 20mm 19mm 21mm;
      font: 8pt "Helvetica Neue", sans-serif;
      color: #58657c;
      @top-left { content: "${runningTitle}"; font-weight: 500; overflow-wrap: anywhere; }
      @bottom-left {
        content: "MEETINGNOTES";
        width: 50%; border-top: .7pt solid #d4dbea;
        font-size: 7.2pt; font-weight: 700; letter-spacing: 1.2pt;
      }
      @bottom-right {
        content: counter(page, decimal-leading-zero) "   /   " counter(pages, decimal-leading-zero);
        width: 50%; border-top: .7pt solid #d4dbea;
        font-weight: 600; letter-spacing: .6pt; color: #414c6a;
      }
    }
    @page :first { margin-top: 17mm; @top-left { content: none; } }
    * { box-sizing: border-box; }
    body {
      --ink: #172745; --accent: #5046c7; --line: #dce2f0;
      margin: 0; color: #29364c;
      font: 10.5pt/1.47 -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
      -webkit-print-color-adjust: exact; overflow-wrap: anywhere;
      orphans: 3; widows: 3; counter-reset: section;
    }
    header { padding-bottom: 13pt; border-bottom: 1.5pt solid var(--accent); margin-bottom: 18pt; }
    .masthead { display: flex; align-items: center; gap: 7pt; margin-bottom: 12pt; }
    .masthead svg { width: 23pt; height: 17pt; color: var(--accent); }
    .brand { font-size: 8pt; font-weight: 750; letter-spacing: 1.45pt; color: var(--accent); }
    .metadata { margin-left: auto; font-size: 9pt; font-weight: 500; color: #52617c; }
    h1, h2, h3, h4, h5, h6 { color: var(--ink); text-wrap: balance; line-height: 1.22; margin: 15pt 0 5pt; }
    header, h1, h2, h3, h4, h5, h6, thead, p:has(+ table) { break-after: avoid; break-inside: avoid; }
    header h1 { margin: 0; font-size: 24pt; line-height: 1.13; letter-spacing: -.65pt; }
    article > :first-child { margin-top: 0; }
    article h1, h2 { font: bold 17pt/1.22 Georgia, serif; margin: 21pt 0 8pt; letter-spacing: -.25pt; }
    article > h2, .actions h2 { counter-increment: section; }
    article > h2::before, .actions h2::before {
      content: counter(section, decimal-leading-zero);
      font: bold 10pt "Helvetica Neue", sans-serif; color: var(--accent);
      padding-right: 8pt; margin-right: 9pt; border-right: 1pt solid #bdb9ed;
      vertical-align: 1.5pt; letter-spacing: .4pt;
    }
    h3 { font-size: 12.5pt; letter-spacing: -.12pt; }
    h4, h5, h6 { font-size: 11pt; }
    h2 + h3 { margin-top: 10pt; }
    p, ul, ol { margin: 0 0 9pt; }
    p, li { text-wrap: pretty; }
    strong { color: var(--ink); font-weight: 650; }
    ul, ol { padding-left: 15pt; }
    li { margin: 5pt 0; padding-left: 2pt; }
    li::marker { color: var(--accent); font-weight: 650; }
    li, tr, blockquote, pre { break-inside: avoid; }
    li > :last-child, blockquote > :last-child { margin-bottom: 0; }
    blockquote { margin: 11pt 0; padding: 6pt 12pt; border-left: 2pt solid var(--accent); background: #f5f6fc; }
    pre { background: #f3f5fa; padding: 9pt; white-space: pre-wrap; }
    code { font: 9pt/1.45 Menlo, monospace; }
    img { max-width: 100%; height: auto; }
    a { color: #4338b6; text-underline-offset: 2pt; }
    hr { margin: 16pt 0; border: 0; border-top: .7pt solid var(--line); }
    table {
      width: 100%; border-collapse: separate; border-spacing: 0;
      margin: 9pt 0 13pt; font-size: 9.5pt; line-height: 1.4; font-variant-numeric: tabular-nums;
    }
    thead { display: table-header-group; }
    th, td { padding: 6pt 8pt; vertical-align: top; border-bottom: .6pt solid var(--line); }
    th { background: #e8ecfb; color: #303c78; font-weight: 700; vertical-align: bottom; }
    th:not([align]) { text-align: left; }
    th:first-child:nth-last-child(2) { min-width: 36mm; }
    td:first-child { color: var(--ink); font-weight: 600; }
    tbody tr:nth-child(even) { background: #f6f8fc; }
    .actions ul { list-style: none; padding: 0; }
    .actions li { display: flex; gap: 9pt; margin: 0; padding: 8pt 0; border-top: .7pt solid var(--line); }
    .actions .box {
      flex: 0 0 11pt; height: 11pt; margin-top: 2pt; border: 1pt solid #7986a0;
      border-radius: 2.5pt; font: bold 8pt/9pt sans-serif; text-align: center;
    }
    .actions .box:not(:empty) { background: var(--accent); border-color: var(--accent); color: white; }
    .actions strong { font-weight: 550; }
    .actions small { display: block; color: #56627c; font-size: 9pt; margin-top: 2pt; }
  `;
}
