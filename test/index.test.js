import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { convert, parse, splitWords, toAss } from '../src/index.js';

const texts = (words) => words.map((w) => w.text);
const dialogues = (ass) => ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
const times = (line) => line.split(',').slice(1, 3);
const seconds = (t) => t.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

const SRT = '1\r\n00:00:01,000 --> 00:00:02,000\r\nHello <i>big</i> world.\r\n\r\n2\r\n00:00:02,500 --> 00:00:03,000\r\nBye\r\n';

test('SRT: words fill the cue, tags are removed, CRLF and BOM are accepted', () => {
  const words = parse(`\uFEFF${SRT}`);
  assert.deepEqual(texts(words), ['Hello', 'big', 'world.', 'Bye']);
  assert.equal(words[0].start, 1);
  assert.ok(Math.abs(words[2].end - 2) < 1e-9);
  assert.equal(words[3].start, 2.5);
});

test('VTT: header, settings, entities and inline word times', () => {
  const words = parse(`WEBVTT

NOTE a comment

00:01.000 --> 00:03.000 align:start
<v Ana>Salt &amp;<00:02.000><c> pepper</c>
`);
  assert.deepEqual(texts(words), ['Salt', '&', 'pepper']);
  assert.equal(words[2].start, 2);
  assert.equal(words[2].end, 3);
});

test('cues that overlap or start together keep all their words', () => {
  const words = parse(`1
00:00:00,000 --> 00:00:02,000
one

2
00:00:00,000 --> 00:00:03,000
two

3
00:00:01,000 --> 00:00:04,000
three
`);
  assert.deepEqual(texts(words), ['one', 'two', 'three']);
  assert.ok(words[1].end <= words[2].start);
});

test('JSON: Whisper segments, including a segment without word times', () => {
  const words = parse(JSON.stringify({
    segments: [
      { start: 0, end: 1, text: ' Well-known', words: [{ word: ' Well', start: 0, end: 0.4 }, { word: '-known', start: 0.4, end: 1 }] },
      { start: 1, end: 2, text: ' in 2026', words: [{ word: ' in', start: 1, end: 1.2 }, { word: ' 2026' }] },
    ],
  }));
  assert.deepEqual(texts(words), ['Well', '-known', 'in', '2026']);
  assert.deepEqual(words.map((w) => w.space), [true, false, true, true]);
});

test('JSON: OpenAI API, ElevenLabs and whisper.cpp', () => {
  assert.deepEqual(texts(parse('{"words":[{"word":"Hi","start":0,"end":1},{"word":"there","start":1,"end":2}]}')), ['Hi', 'there']);
  const eleven = parse(JSON.stringify({ words: [
    { text: 'Hi', start: 0, end: 1, type: 'word' },
    { text: ' ', start: 1, end: 1.1, type: 'spacing' },
    { text: '(laughs)', start: 1.1, end: 1.5, type: 'audio_event' },
    { text: 'you', start: 1.5, end: 2, type: 'word' },
  ] }));
  assert.deepEqual(eleven.map((w) => [w.text, w.space]), [['Hi', true], ['you', true]]);
  const cpp = parse('{"transcription":[{"offsets":{"from":500,"to":1500},"text":" Hi there"}]}');
  assert.equal(cpp[0].start, 0.5);
  assert.equal(cpp[1].end, 1.5);
});

test('languages without spaces are split into words', () => {
  const words = splitWords('今天天气很好。');
  assert.ok(words.length > 1);
  assert.equal(texts(words).join(''), '今天天气很好。');
  assert.ok(words.slice(1).every((w) => !w.space));
});

test('pop mode: one event per word, in order, never overlapping', () => {
  const lines = dialogues(toAss([
    { text: 'a', start: 1, end: 1, space: true },
    { text: 'b', start: 1, end: 1, space: true },
    { text: 'c', start: 1.05, end: 2, space: true },
  ]));
  assert.equal(lines.length, 3);
  const spans = lines.map((l) => times(l).map(seconds));
  spans.forEach(([start, end], i) => {
    assert.ok(end > start);
    if (i) assert.ok(start >= spans[i - 1][1]);
  });
});

test('highlight mode: groups break at sentence ends and colour one word', () => {
  const lines = dialogues(convert(SRT, { mode: 'highlight', words: 5, maxChars: 40 }));
  assert.equal(lines.length, 4);
  assert.match(lines[1], /Hello \{\\1c&H0000E1FF&\}big\{\\1c&H00FFFFFF&\} world\.$/);
  assert.doesNotMatch(lines[3], /world/);
});

test('times over an hour are written correctly', () => {
  const [line] = dialogues(toAss([{ text: 'late', start: 3661.5, end: 3662, space: true }]));
  assert.deepEqual(times(line), ['1:01:01.50', '1:01:02.00']);
});

test('text cannot inject ASS tags', () => {
  const ass = toAss([{ text: '{\\fs200}x', start: 0, end: 1, space: true }], { animate: false });
  assert.ok(dialogues(ass)[0].endsWith('\\{\\\u2060fs200\\}x'));
});

test('only words too wide for the frame are shrunk', () => {
  const [short, long] = dialogues(toAss([
    { text: 'short', start: 0, end: 1, space: true },
    { text: 'internationalization', start: 1, end: 2, space: true },
  ]));
  assert.doesNotMatch(short, /\\fs\d/);
  assert.match(long, /\\fs\d+/);
});

test('bad input and options give clear errors', () => {
  assert.throws(() => parse('hello'), /No captions found/);
  assert.throws(() => parse('{"foo":1}'), /Unrecognised JSON/);
  assert.throws(() => convert(SRT, { mode: 'spin' }), /mode must be/);
  assert.throws(() => convert(SRT, { color: 'red' }), /hex colour/);
  assert.throws(() => convert(SRT, { words: NaN }), /words must be/);
});

test('command line: writes a file and refuses to overwrite it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wordpop-test-'));
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' });
  try {
    writeFileSync(join(dir, 'in.srt'), SRT);
    assert.equal(run('in.srt', '--uppercase').status, 0);
    assert.match(readFileSync(join(dir, 'in.ass'), 'utf8'), /HELLO/);
    const again = run('in.srt');
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already exists/);
    assert.equal(run('in.srt', '--force').status, 0);
    assert.match(run('missing.srt').stderr, /File not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
