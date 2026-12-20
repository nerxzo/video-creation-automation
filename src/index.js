// Turn subtitles or speech-to-text output into word-by-word ASS captions.
// No dependencies. All times are in seconds.

/** Shortest time a word may stay on screen. */
const MIN_WORD = 0.04;
/** Pauses shorter than this are bridged, so captions do not flicker. */
const BRIDGE_GAP = 0.3;
/** Pauses longer than this always start a new group. */
const GROUP_GAP = 0.6;

// Scripts normally written without spaces between words.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const SENTENCE_END = /[.!?…。！？]["'”’)\]]*$/u;

export const DEFAULTS = Object.freeze({
  mode: 'pop',
  words: 3,
  maxChars: 18,
  width: 1080,
  height: 1920,
  font: 'Arial',
  fontSize: undefined, // derived from the frame size
  color: '#FFFFFF',
  highlight: '#FFE100',
  outline: '#000000',
  position: 'bottom',
  uppercase: false,
  animate: true,
});

// ---------------------------------------------------------------- parsing

function parseTime(text) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(text.trim());
  if (!m) throw new Error(`Invalid timestamp: "${text}"`);
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', lrm: '', rlm: '' };

function cleanText(text) {
  return text
    .replace(/<\/?[a-z][^>]*>/gi, '') // <i>, <c.yellow>, <v Speaker>
    .replace(/\{\\[^}]*\}/g, '') // ASS tags that sometimes leak into SRT
    .replace(/&(amp|lt|gt|nbsp|quot|lrm|rlm);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split text into display words, including languages written without spaces. */
export function splitWords(text) {
  const out = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    if (!UNSPACED.test(token)) {
      out.push({ text: token, space: true });
      continue;
    }
    let first = true;
    for (const { segment, isWordLike } of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(token)) {
      if (!isWordLike && !first) out[out.length - 1].text += segment;
      else out.push({ text: segment, space: first });
      first = false;
    }
  }
  return out;
}

/** Share a time span between words: longer words and sentence ends get more. */
function estimateWords(text, start, end) {
  const words = splitWords(text);
  const weights = words.map(({ text: t }) => [...t].length + 2 + (/[.!?,;:…。！？、，]$/u.test(t) ? 3 : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  let at = start;
  return words.map((word, i) => {
    const from = at;
    at += ((end - start) * weights[i]) / total;
    return { ...word, start: from, end: at };
  });
}

/** Parse SRT or WebVTT into words. Inline VTT word timestamps are used if present. */
export function parseSubtitles(source) {
  const cues = [];
  const blocks = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const at = lines.findIndex((line) => line.includes('-->'));
    if (at === -1) continue;
    const [from, to] = lines[at].split('-->');
    const start = parseTime(from);
    const end = parseTime(to.trim().split(/\s+/)[0]);
    const body = lines.slice(at + 1).join(' ');
    if (end > start && cleanText(body.replace(/<[\d:.]+>/g, ' '))) cues.push({ start, end, body });
  }
  cues.sort((a, b) => a.start - b.start);

  const words = [];
  let carried = '';
  cues.forEach((cue, i) => {
    const next = cues[i + 1];
    // Cues that start together cannot be shown one after another, so join them.
    if (next && next.start - cue.start < MIN_WORD) {
      carried += `${cue.body} `;
      next.end = Math.max(next.end, cue.end);
      return;
    }
    const body = carried + cue.body;
    carried = '';
    const end = next ? Math.min(cue.end, next.start) : cue.end;
    const parts = body.split(/<((?:\d+:)?\d{1,2}:\d{1,2}\.\d{3})>/);
    let from = cue.start;
    for (let p = 0; p < parts.length; p += 2) {
      const to = p + 1 < parts.length ? Math.min(parseTime(parts[p + 1]), end) : end;
      words.push(...estimateWords(cleanText(parts[p]), from, Math.max(to, from)));
      from = Math.max(to, from);
    }
  });
  return words;
}

const timed = (w) => Number.isFinite(w.start) && Number.isFinite(w.end);

function wordsFromList(list) {
  const items = list.map((w) => ({ raw: String(w.word ?? w.text ?? ''), start: w.start, end: w.end, type: w.type }));
  const hasSpaces = items.some((w) => /^\s/.test(w.raw) || w.type === 'spacing');
  const out = [];
  let gap = true;
  for (const item of items) {
    const text = item.raw.trim();
    if (!text) {
      gap = true;
      continue;
    }
    if (item.type === 'audio_event') continue;
    const space = hasSpaces ? gap || /^\s/.test(item.raw) : !UNSPACED.test(text);
    out.push({ text, space, start: item.start, end: item.end });
    gap = /\s$/.test(item.raw);
  }
  return out;
}

/**
 * Parse speech-to-text JSON: Whisper, WhisperX, whisper.cpp, the OpenAI
 * transcription API (verbose_json) and ElevenLabs speech to text.
 */
export function parseTranscript(data) {
  if (Array.isArray(data)) data = { words: data };
  if (Array.isArray(data?.words) && data.words.length) {
    const words = wordsFromList(data.words);
    if (words.every(timed)) return words;
  }
  if (Array.isArray(data?.segments)) {
    return data.segments.flatMap((s) => {
      const words = wordsFromList(s.words ?? []);
      if (words.length && words.every(timed)) return words;
      return timed(s) ? estimateWords(cleanText(s.text ?? ''), s.start, s.end) : [];
    });
  }
  if (Array.isArray(data?.transcription)) {
    return data.transcription.flatMap((s) =>
      estimateWords(cleanText(s.text), s.offsets.from / 1000, s.offsets.to / 1000));
  }
  throw new Error('Unrecognised JSON: expected "words", "segments" or "transcription" with timings');
}

/** Parse any supported input. The format is detected from the content. */
export function parse(source) {
  const words = /^\uFEFF?\s*[[{]/.test(source)
    ? parseTranscript(JSON.parse(source.replace(/^\uFEFF/, '')))
    : parseSubtitles(source);
  if (!words.length) throw new Error('No captions found. Supported input: SRT, WebVTT or speech-to-text JSON');
  return words;
}

// ----------------------------------------------------------------- timing

/** Put words in order and make sure each one is visible and none overlap. */
function normalise(words) {
  const out = [...words].sort((a, b) => a.start - b.start).map((w) => ({ ...w }));
  out.forEach((w, i) => {
    if (i) w.start = Math.max(w.start, out[i - 1].start + MIN_WORD);
  });
  out.forEach((w, i) => {
    w.end = Math.max(w.end, w.start + MIN_WORD);
    const next = out[i + 1];
    if (next && (w.end > next.start || next.start - w.end < BRIDGE_GAP)) w.end = next.start;
  });
  return out;
}

function groupWords(words, maxWords, maxChars) {
  const groups = [];
  let length = 0;
  words.forEach((word, i) => {
    const previous = words[i - 1];
    const size = [...word.text].length;
    const group = groups[groups.length - 1];
    if (!group || group.length >= maxWords || length + 1 + size > maxChars
      || word.start - previous.end > GROUP_GAP || SENTENCE_END.test(previous.text)) {
      groups.push([word]);
      length = size;
    } else {
      group.push(word);
      length += 1 + size;
    }
  });
  return groups;
}

// ---------------------------------------------------------------- writing

function assColor(hex, name) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`${name} must be a hex colour like #FFE100, got "${hex}"`);
  return `&H00${m[3]}${m[2]}${m[1]}`.toUpperCase();
}

function assTime(seconds) {
  const cs = Math.round(seconds * 100);
  const pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

// Braces open ASS tags and "\n" would be read as a line break.
const assText = (text) => text.replace(/\\/g, '\\\u2060').replace(/\{/g, '\\{').replace(/\}/g, '\\}');

const POP = '\\fscx75\\fscy75\\t(0,70,\\fscx108\\fscy108)\\t(70,130,\\fscx100\\fscy100)';
const HEIGHT = { top: 0.2, middle: 0.5, bottom: 0.72 };

function checkOptions(o) {
  if (!['pop', 'highlight'].includes(o.mode)) throw new Error(`mode must be "pop" or "highlight", got "${o.mode}"`);
  if (!(o.position in HEIGHT)) throw new Error(`position must be "top", "middle" or "bottom", got "${o.position}"`);
  for (const key of ['words', 'maxChars', 'width', 'height', 'fontSize']) {
    if (!Number.isInteger(o[key]) || o[key] < 1) throw new Error(`${key} must be a whole number above 0, got "${o[key]}"`);
  }
  if (/[,\r\n]/.test(o.font)) throw new Error('font must not contain commas or line breaks');
}

/** Build an ASS subtitle file from words. */
export function toAss(words, options = {}) {
  const given = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined));
  const o = { ...DEFAULTS, ...given };
  o.fontSize ??= Math.round(Math.min(o.width, o.height) * (o.mode === 'pop' ? 0.13 : 0.09));
  checkOptions(o);

  const color = assColor(o.color, 'color');
  const highlight = assColor(o.highlight, 'highlight');
  const outline = assColor(o.outline, 'outline');
  const place = `\\an5\\pos(${Math.round(o.width / 2)},${Math.round(o.height * HEIGHT[o.position])})`;
  const cased = (w) => (o.uppercase ? w.text.toLocaleUpperCase() : w.text);
  const show = (w) => assText(cased(w));
  // Shrink captions that would run off the frame. Widths are rough, on the safe side.
  const fit = (group) => {
    const line = group.map((w, i) => (i && w.space ? ' ' : '') + cased(w)).join('');
    const ems = [...line].reduce((sum, c) => sum + (UNSPACED.test(c) ? 1 : /\p{Lu}/u.test(c) ? 0.78 : 0.6), 0);
    const size = Math.floor((o.width * 0.88) / ems);
    return size < o.fontSize ? `\\fs${size}` : '';
  };
  const event = (start, end, tags, text) =>
    `Dialogue: 0,${assTime(start)},${assTime(end)},Caption,,0,0,0,,{${place}${tags}}${text}`;

  const ready = normalise(words);
  const events = [];
  if (o.mode === 'pop') {
    for (const w of ready) events.push(event(w.start, w.end, fit([w]) + (o.animate ? POP : ''), show(w)));
  } else {
    for (const group of groupWords(ready, o.words, o.maxChars)) {
      group.forEach((active, i) => {
        const end = group[i + 1]?.start ?? active.end;
        const text = group.map((w, j) => {
          const gap = j && w.space ? ' ' : '';
          return gap + (j === i ? `{\\1c${highlight}&}${show(w)}{\\1c${color}&}` : show(w));
        }).join('');
        // Only the first event pops; later ones just move the highlight.
        events.push(event(active.start, end, fit(group) + (o.animate && i === 0 ? POP : ''), text));
      });
    }
  }

  const margin = Math.round(o.width * 0.06);
  const border = Math.max(1, Math.round(o.fontSize * 0.07));
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${o.width}
PlayResY: ${o.height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,${o.font},${o.fontSize},${color},${color},${outline},&H80000000,-1,0,0,0,100,100,0,0,1,${border},${Math.round(border / 3)},5,${margin},${margin},0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}

/** Parse any supported input and return an ASS file as a string. */
export function convert(source, options) {
  return toAss(parse(source), options);
}
