// PDF 읽기·페이지 그리기 (pdf.js)
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38';

let libP = null;
export function loadPdfjs() {
  return (libP ??= import(`${PDFJS}/build/pdf.min.mjs`).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = `${PDFJS}/build/pdf.worker.min.mjs`;
    return lib;
  }));
}

/** data: ArrayBuffer (pdf.js가 버퍼를 넘겨받아 원본은 못 쓰게 되므로 매번 새로 읽어서 넘길 것) */
export async function openPdf(data) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({
    data,
    cMapUrl: `${PDFJS}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS}/standard_fonts/`,
  });
  try {
    return await task.promise;
  } catch (e) {
    if (e?.name === 'PasswordException') throw new Error('암호가 걸린 PDF는 읽을 수 없어요. 암호를 해제한 PDF로 저장해 주세요.');
    throw new Error('PDF를 열지 못했어요: ' + (e?.message || e));
  }
}

/** 페이지를 긴 변 longSide 픽셀 크기의 캔버스로 */
export async function renderPage(pdf, pageNo, longSide = 1800) {
  const page = await pdf.getPage(pageNo);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = longSide / Math.max(vp1.width, vp1.height);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // 'print'로 그리면 화면 갱신(requestAnimationFrame)을 기다리지 않아서, 다른 탭에 가 있어도 멈추지 않음
  await page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
  page.cleanup();
  return canvas;
}

/** 글자 조각과 위치(0~1 비율). 스캔본이면 빈 배열 */
export async function pageTextItems(pdf, pageNo) {
  const page = await pdf.getPage(pageNo);
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const items = [];
  for (const it of tc.items) {
    if (typeof it.str !== 'string' || !it.str.trim()) continue;
    const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
    items.push({ str: it.str, x: x / vp.width, y: y / vp.height, w: (it.width || 0) / vp.width });
  }
  return items;
}

/** 가로 범위 x0~x1(0~1)에 있는 글자 조각을 줄 단위 텍스트로 */
export function itemsToText(items, x0 = 0, x1 = 1) {
  const sel = items.filter((it) => {
    const cx = it.x + it.w / 2;
    return cx >= x0 && cx < x1;
  });
  sel.sort((a, b) => a.y - b.y);
  const lines = [];
  for (const it of sel) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(it.y - last.y) < 0.006) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  return lines.map((l) => {
    l.items.sort((a, b) => a.x - b.x);
    let s = '';
    let prevEnd = null;
    for (const it of l.items) {
      if (prevEnd !== null && it.x - prevEnd > 0.008 && !s.endsWith(' ')) s += ' ';
      s += it.str;
      prevEnd = it.x + it.w;
    }
    return s;
  }).join('\n').trim();
}

/** 페이지에 들어 있는 글자(텍스트 레이어). 스캔본이면 빈 문자열 */
export async function pageText(pdf, pageNo) {
  const page = await pdf.getPage(pageNo);
  const tc = await page.getTextContent();
  let s = '';
  for (const it of tc.items) {
    if (typeof it.str !== 'string') continue;
    s += it.str;
    if (it.hasEOL) s += '\n';
  }
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
