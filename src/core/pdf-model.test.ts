import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPdfModel, detectColumns, lacksText, pageLabel, pageStarts, wordAtItem, type PdfModel, type PdfPageText, type PdfTextItem } from './pdf-model.ts';

// Página sintética em pontos (Carta, 612 × 792), corpo de 10 pt com entrelinha de 12 pt, margens de 72 pt: a
// linha cheia vai até 540. A largura de cada item é a conta simples de 5 pt por caractere, a não ser que o teste
// diga outra coisa (`w`): o que importa é onde a linha termina em relação à margem direita.
const W = 612;
const H = 792;
const LEFT = 72;
const RIGHT = 540;
const BODY = 10;
const LEAD = 12;

interface L {
  text: string;
  /** Recuo em pontos. */
  indent?: number;
  /** Termina na margem direita (padrão) ou onde o texto acaba. */
  full?: boolean;
  h?: number;
  /** Espaço extra antes, em pontos. */
  before?: number;
  /** Vários itens na mesma linha, com estas larguras de vão entre eles. */
  split?: boolean;
}

function page(lines: L[], extra: PdfTextItem[] = []): PdfPageText {
  const items: PdfTextItem[] = [...extra];
  let y = H - LEFT;
  for (const l of lines) {
    y -= (l.before ?? 0) + LEAD;
    const x = LEFT + (l.indent ?? 0);
    const h = l.h ?? BODY;
    const natural = l.text.length * 5;
    const w = l.full === false ? natural : RIGHT - x;
    if (l.split) {
      // um item por palavra, com o espaço como vão (sem caractere de espaço nos itens)
      const words = l.text.split(' ');
      const step = w / l.text.length;
      let cx = x;
      words.forEach((word, i) => {
        items.push({ str: word, x: cx, y, w: word.length * step, h, eol: i === words.length - 1 });
        cx += (word.length + 1) * step;
      });
    } else {
      items.push({ str: l.text, x, y, w, h, eol: true });
    }
  }
  return { width: W, height: H, items };
}

function blockTexts(pdf: PdfModel): string[] {
  return pdf.model.blocks.map((b) => b.text);
}

/** O texto de uma palavra remontado a partir dos itens de origem (sem o hífen que foi tirado). */
function fromSpans(pages: PdfPageText[], pdf: PdfModel, w: number): string {
  return pdf.wordSpans[w].map((s) => pages[s.page].items[s.item].str.slice(s.start, s.end)).join('');
}

function wordIndex(pdf: PdfModel, text: string): number {
  const i = pdf.model.words.findIndex((w) => pdf.model.blocks[w.block].text.slice(w.start, w.end) === text);
  assert.ok(i >= 0, `palavra ${text}`);
  return i;
}

test('recuo da primeira linha separa parágrafos; as linhas do mesmo parágrafo se juntam com espaço', () => {
  const pages = [page([
    { text: 'The old pond was quiet that morning and the', indent: 18 },
    { text: 'water held the light of the sky for a while.', full: false },
    { text: 'A frog jumped in and the sound was gone before', indent: 18 },
    { text: 'anyone could hear it.', full: false },
  ])];
  const pdf = buildPdfModel(pages);
  assert.deepEqual(blockTexts(pdf), [
    'The old pond was quiet that morning and the water held the light of the sky for a while.',
    'A frog jumped in and the sound was gone before anyone could hear it.',
  ]);
  assert.ok(pdf.model.blocks.every((b) => b.kind === 'paragraph'));
});

test('hífen de fim de linha: "satu-" + "rated" vira uma palavra, com dois pedaços, um em cada item', () => {
  const pages = [page([
    { text: 'The colors were deeply satu-' },
    { text: 'rated and bright in the sun.', full: false },
  ])];
  const pdf = buildPdfModel(pages);
  assert.equal(blockTexts(pdf)[0], 'The colors were deeply saturated and bright in the sun.');
  const w = wordIndex(pdf, 'saturated');
  assert.equal(pdf.wordSpans[w].length, 2);
  assert.deepEqual(pdf.wordSpans[w].map((s) => s.item), [0, 1]);
  assert.equal(fromSpans(pages, pdf, w), 'saturated');
});

test('hífen de fim de linha com a linha seguinte começando por espaço: " rated" não vira "satu rated"', () => {
  const pages = [page([
    { text: 'The colors were deeply satu-' },
    { text: ' rated and bright in the sun.', full: false },
  ])];
  const pdf = buildPdfModel(pages);
  assert.equal(blockTexts(pdf)[0], 'The colors were deeply saturated and bright in the sun.');
  const w = wordIndex(pdf, 'saturated');
  assert.deepEqual(pdf.wordSpans[w].map((s) => s.item), [0, 1]);
  assert.equal(fromSpans(pages, pdf, w), 'saturated');
});

test('hífen legítimo: fica quando o documento usa a forma com hífen, com prefixo que pede hífen, ou antes de maiúscula e número', () => {
  const pages = [page([
    { text: 'It is a well-known fact that the work was hard.', indent: 18, full: false },
    { text: 'Everyone knew the story was well-', indent: 18 },
    { text: 'known by then, and it was self-' },
    { text: 'evident to all of the people who read about the pre-' },
    { text: 'war years and the COVID-' },
    { text: '19 period in the anti-' },
    { text: 'American press.', full: false },
  ])];
  const text = blockTexts(buildPdfModel(pages))[1];
  assert.match(text, /was well-known by then/);
  assert.match(text, /was self-evident to all/);
  assert.match(text, /the pre-war years/);
  assert.match(text, /the COVID-19 period/);
  assert.match(text, /the anti-American press/);
});

test('hífen: a forma sem hífen no documento ganha; hífen suave sempre sai', () => {
  const pages = [page([
    { text: 'The wellknown author arrived early.', indent: 18, full: false },
    { text: 'Then the well-', indent: 18 },
    { text: 'known author spoke and the infor­' },
    { text: 'mation was clear.', full: false },
  ])];
  const text = blockTexts(buildPdfModel(pages))[1];
  assert.equal(text, 'Then the wellknown author spoke and the information was clear.');
});

test('cabeçalho e rodapé repetidos e o número de página saem; o parágrafo continua na página seguinte', () => {
  const header = (n: number): PdfTextItem => ({ str: 'JOURNAL OF QUIET THINGS', x: 220, y: H - 36, w: 170, h: 8, eol: true });
  const footer = (n: number): PdfTextItem => ({ str: `Page ${n} of 3`, x: 280, y: 30, w: 50, h: 8, eol: true });
  const p1 = page([
    { text: 'The house stood alone at the edge of the woods,', indent: 18 },
    { text: 'and nobody remembered who had built it or when' },
  ], [header(1), footer(1)]);
  const p2 = page([
    { text: 'the last family had left it behind for the city.', full: false },
    { text: 'Years went by and the roof began to fall in.', indent: 18, full: false },
  ], [header(2), footer(2)]);
  const p3 = page([
    { text: 'In the end only the chimney was left.', indent: 18, full: false },
    { text: '3', indent: 230, full: false, before: 620, h: 8 },
  ], [header(3)]);
  const pages = [p1, p2, p3];
  const pdf = buildPdfModel(pages);
  assert.deepEqual(blockTexts(pdf), [
    'The house stood alone at the edge of the woods, and nobody remembered who had built it or when the last family had left it behind for the city.',
    'Years went by and the roof began to fall in.',
    'In the end only the chimney was left.',
  ]);
  // A palavra "the" do começo da página 2 é da página 2.
  const w = pdf.model.words.findIndex((x, i) => pdf.wordPage[i] === 1);
  assert.equal(pdf.model.blocks[0].text.slice(pdf.model.words[w].start, pdf.model.words[w].end), 'the');
  assert.deepEqual(pdf.pageFirstWord.map((i) => (i >= 0 ? pdf.wordPage[i] : -1)), [0, 1, 2]);
});

test('cabeçalho repetido com o número trocado em cada página sai pela repetição (os dígitos contam como um só)', () => {
  const header = (str: string): PdfTextItem => ({ str, x: 200, y: H - 36, w: 200, h: 8, eol: true });
  const lines = ['Rain fell all night long.', 'The river rose by morning.', 'Nobody went out that day.'];
  const doc = (headers: string[]): string => blockTexts(buildPdfModel(lines.map((text, i) => page([{ text, indent: 18, full: false }], [header(headers[i])])))).join(' | ');
  const repeated = doc(['CHAPTER 3 · NOTES ON RAIN', 'CHAPTER 4 · NOTES ON RAIN', 'CHAPTER 15 · NOTES ON RAIN']);
  assert.doesNotMatch(repeated, /CHAPTER|NOTES/);
  assert.match(repeated, /Rain fell all night long\. The river rose by morning\. Nobody went out that day\./);
  // Controle: com o resto do texto diferente, não há repetição, e o cabeçalho fica.
  assert.match(doc(['CHAPTER 3 · ON RAIN', 'CHAPTER 4 · ON RIVERS', 'CHAPTER 15 · ON FLOODS']), /CHAPTER 4 · ON RIVERS/);
});

test('número de página romano só se for romano válido e da altura do corpo: "IV" do título e "did", "civil", "vivid" ficam', () => {
  const pages = [page([
    { text: 'The water rose slowly over the low fields and the road.', indent: 18, full: false },
  ], [
    { str: 'IV', x: 290, y: H - 40, w: 24, h: 18, eol: true },
    { str: 'civil', x: 72, y: 80, w: 25, h: BODY, eol: true },
    { str: 'did', x: 72, y: 68, w: 15, h: BODY, eol: true },
    { str: 'vivid', x: 72, y: 56, w: 25, h: BODY, eol: true },
    { str: 'xii', x: 300, y: 30, w: 15, h: 8, eol: true },
  ])];
  const texts = blockTexts(buildPdfModel(pages));
  assert.equal(texts[0], 'IV', 'o título do capítulo, mais alto que o corpo, fica');
  const all = texts.join(' | ');
  for (const word of ['civil', 'did', 'vivid']) assert.match(all, new RegExp(`\\b${word}\\b`), word);
  assert.doesNotMatch(all, /\bxii\b/, 'o número romano da página sai');
});

test('espaço vertical maior que a entrelinha separa parágrafos sem recuo; linha curta com ponto também', () => {
  const pages = [page([
    { text: 'First paragraph has two lines and it keeps going' },
    { text: 'until here', full: false },
    { text: 'Second paragraph starts after a blank space and', before: 10 },
    { text: 'ends with a full stop.', full: false },
    { text: 'Third one has no indent and no space before it.', full: false },
  ])];
  assert.deepEqual(blockTexts(buildPdfModel(pages)), [
    'First paragraph has two lines and it keeps going until here',
    'Second paragraph starts after a blank space and ends with a full stop.',
    'Third one has no indent and no space before it.',
  ]);
});

test('fonte maior e texto curto vira heading', () => {
  const pages = [page([
    { text: 'Chapter One', h: 18, full: false },
    { text: 'It was a bright cold day in April, and the clocks', indent: 18, before: 8 },
    { text: 'were striking thirteen.', full: false },
  ])];
  const pdf = buildPdfModel(pages);
  assert.deepEqual(pdf.model.blocks.map((b) => [b.kind, b.text]), [
    ['heading', 'Chapter One'],
    ['paragraph', 'It was a bright cold day in April, and the clocks were striking thirteen.'],
  ]);
});

test('itens separados na mesma linha ganham espaço; cada palavra aponta para o próprio item', () => {
  const pages = [page([
    { text: 'Words come in separate items here', split: true, full: false },
  ])];
  const pdf = buildPdfModel(pages);
  assert.equal(blockTexts(pdf)[0], 'Words come in separate items here');
  pdf.model.words.forEach((w, i) => {
    assert.equal(pdf.wordSpans[i].length, 1);
    assert.equal(pdf.wordSpans[i][0].item, i);
    assert.equal(fromSpans(pages, pdf, i), pdf.model.blocks[0].text.slice(w.start, w.end));
  });
});

test('todo pedaço remonta exatamente a palavra (sem o hífen tirado), num documento de várias páginas', () => {
  const pages = [
    page([{ text: 'The colors were deeply satu-', indent: 18 }, { text: 'rated, and the "quiet" pond — still — was there.', full: false }]),
    page([{ text: 'Another page; another (short) para-', indent: 18 }, { text: 'graph ends.', full: false }]),
  ];
  const pdf = buildPdfModel(pages);
  pdf.model.words.forEach((w, i) => {
    const text = pdf.model.blocks[w.block].text.slice(w.start, w.end);
    assert.equal(fromSpans(pages, pdf, i), text, `palavra ${i}`);
  });
});

test('sem texto: nenhuma palavra, nenhuma página com palavra, e lacksText', () => {
  const pages = [{ width: W, height: H, items: [] }, { width: W, height: H, items: [{ str: ' ', x: 0, y: 0, w: 1, h: 1 }] }];
  const pdf = buildPdfModel(pages);
  assert.equal(pdf.model.words.length, 0);
  assert.deepEqual(pdf.pageFirstWord, [-1, -1]);
  assert.equal(lacksText(pdf, 2), true);
  // Só número de página em 30 páginas (digitalizado): também.
  const scanned = Array.from({ length: 30 }, (_, i) => page([{ text: String(i + 1), indent: 230, full: false, before: 660, h: 8 }]));
  assert.equal(lacksText(buildPdfModel(scanned), 30), true);
  assert.equal(lacksText(buildPdfModel([page([{ text: 'A short note with enough words to read.', full: false }])]), 1), false);
});

test('pageLabel, pageStarts e wordAtItem', () => {
  const pages = [
    page([{ text: 'One two three four.', full: false }]),
    { width: W, height: H, items: [] },
    page([{ text: 'Five six', split: true, full: false }]),
  ];
  const pdf = buildPdfModel(pages);
  assert.equal(pageLabel(pdf, 3, 0), 'Página 1 de 3');
  assert.equal(pageLabel(pdf, 3, 4), 'Página 3 de 3');
  assert.equal(pageLabel(pdf, 3, 4, true), 'Fim do PDF');
  assert.deepEqual(pageStarts(pdf), [0, 4]);
  assert.equal(wordAtItem(pdf, 0, 0, 5), 1); // "two"
  assert.equal(wordAtItem(pdf, 0, 0, 3), 0); // o espaço depois de "One": a mais perto
  assert.equal(wordAtItem(pdf, 2, 1, 0), 5); // "six"
  assert.equal(wordAtItem(pdf, 1, 0, 0), null);
});

// ---------------------------------------------------------------- duas colunas

// Colunas de 216 pt: a da esquerda de 72 a 288, a da direita de 324 a 540 (calha de 36 pt).
const COL = 216;
const LEFT_COL = [
  ['Left one begins here and', 'continues on this line and', 'ends on this short line.'],
  ['Left two begins again and', 'it keeps going for a while', 'and it ends right here.'],
];
const RIGHT_COL = [
  ['Right one starts at the top', 'of the second column and', 'stops here for good.'],
  ['Right two is the last one', 'on this page and it is', 'over now.'],
];
const joined = (paras: string[][]): string[] => paras.map((p) => p.join(' '));

/** Itens de uma coluna: primeira linha do parágrafo recuada 14 pt, a última na largura do texto. */
function columnItems(x: number, paras: string[][], top = H - LEFT - LEAD): PdfTextItem[] {
  const out: PdfTextItem[] = [];
  let y = top;
  for (const para of paras) {
    para.forEach((text, i) => {
      const indent = i === 0 ? 14 : 0;
      const last = i === para.length - 1;
      out.push({ str: text, x: x + indent, y, w: last ? text.length * 5 : COL - indent, h: BODY, eol: true });
      y -= LEAD;
    });
  }
  return out;
}

function interleave(a: PdfTextItem[], b: PdfTextItem[]): PdfTextItem[] {
  const out: PdfTextItem[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) out.push(a[i]);
    if (b[i]) out.push(b[i]);
  }
  return out;
}

test('duas colunas desenhadas linha a linha, alternando: a da esquerda inteira, depois a da direita, sem juntar linhas', () => {
  const pages: PdfPageText[] = [{ width: W, height: H, items: interleave(columnItems(72, LEFT_COL), columnItems(324, RIGHT_COL)) }];
  const cols = detectColumns(pages[0]);
  assert.ok(cols && cols.gutter > 288 && cols.gutter < 324, `calha entre as colunas: ${JSON.stringify(cols)}`);
  const pdf = buildPdfModel(pages);
  assert.deepEqual(blockTexts(pdf), [...joined(LEFT_COL), ...joined(RIGHT_COL)]);
  for (let w = 0; w < pdf.wordSpans.length; w++) {
    const word = pdf.model.blocks[pdf.model.words[w].block].text.slice(pdf.model.words[w].start, pdf.model.words[w].end);
    assert.equal(fromSpans(pages, pdf, w), word, 'cada palavra aponta para o próprio item');
  }
});

test('duas colunas já na ordem do fluxo continuam certas', () => {
  const pages: PdfPageText[] = [{ width: W, height: H, items: [...columnItems(72, LEFT_COL), ...columnItems(324, RIGHT_COL)] }];
  assert.deepEqual(blockTexts(buildPdfModel(pages)), [...joined(LEFT_COL), ...joined(RIGHT_COL)]);
});

test('título largo em cima das duas colunas: lido primeiro, e as colunas depois', () => {
  const title: PdfTextItem = { str: 'A Title That Crosses Both Columns', x: 72, y: H - 60, w: 400, h: 18, eol: true };
  const items = interleave(columnItems(72, LEFT_COL, H - 100), columnItems(324, RIGHT_COL, H - 100));
  const pages: PdfPageText[] = [{ width: W, height: H, items: [...items, title] }];
  const pdf = buildPdfModel(pages);
  assert.deepEqual(blockTexts(pdf), ['A Title That Crosses Both Columns', ...joined(LEFT_COL), ...joined(RIGHT_COL)]);
  assert.equal(pdf.model.blocks[0].kind, 'heading');
});

test('uma coluna com recuo e linhas curtas não vira duas colunas', () => {
  const pages = [page([
    { text: 'The first paragraph starts with an indent and goes on,', indent: 18 },
    { text: 'and the second line is full, and the third is short.', full: false },
    { text: 'Then another paragraph starts with an indent as well,', indent: 18 },
    { text: 'with a full line under it that runs to the margin,' },
    { text: 'and one more that is full and ends at the margin too,' },
    { text: 'and the last line is short.', full: false },
  ])];
  assert.equal(detectColumns(pages[0]), null);
  assert.deepEqual(blockTexts(buildPdfModel(pages)), [
    'The first paragraph starts with an indent and goes on, and the second line is full, and the third is short.',
    'Then another paragraph starts with an indent as well, with a full line under it that runs to the margin, and one more that is full and ends at the margin too, and the last line is short.',
  ]);
});

test('tabela curta com os números à direita não vira coluna: não atravessa a altura do texto', () => {
  const body = page([
    { text: 'A short report on the harvest of the year, written in', indent: 18 },
    { text: 'one column with full lines from the left margin to the' },
    { text: 'right margin, followed by a small table of what was' },
    { text: 'picked in the orchard during the autumn months.', full: false },
  ]);
  const rows = ['Apples', 'Pears', 'Plums'].map((label, i): PdfTextItem[] => [
    { str: label, x: 72, y: 600 - i * LEAD, w: label.length * 5, h: BODY },
    { str: String(12 + i), x: 500, y: 600 - i * LEAD, w: 10, h: BODY, eol: true },
  ]).flat();
  const pages: PdfPageText[] = [{ ...body, items: [...body.items, ...rows] }];
  assert.equal(detectColumns(pages[0]), null);
  const text = blockTexts(buildPdfModel(pages)).join(' | ');
  assert.match(text, /Apples 12/);
  assert.match(text, /Pears 13/);
  assert.match(text, /picked in the orchard during the autumn months\./);
});
