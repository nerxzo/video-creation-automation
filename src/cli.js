#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse as parsePath, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { convert } from './index.js';

const HELP = `Word-by-word captions from subtitles or speech-to-text output.

Usage
  wordpop-captions <input.srt|.vtt|.json> [options]

Output
  -o, --out <file>       Output file (default: input name with .ass, or
                         <video>-captioned.mp4 when --video is used)
  -v, --video <file>     Burn the captions into this video (needs ffmpeg)
  -f, --force            Overwrite the output file if it exists

Captions
  -m, --mode <mode>      pop: one word at a time (default)
                         highlight: short groups, current word coloured
      --words <n>        Most words per group in highlight mode (default 3)
      --max-chars <n>    Most characters per group in highlight mode (default 18)

Look
      --size <WxH>       Frame size (default 1080x1920, or the video's size)
      --font <name>      Installed font (default Arial)
      --font-size <n>    Font size in pixels (default depends on the frame)
      --color <hex>      Text colour (default #FFFFFF)
      --highlight <hex>  Current word colour (default #FFE100)
      --outline <hex>    Outline colour (default #000000)
      --position <pos>   top, middle or bottom (default bottom)
      --uppercase        Show words in capitals
      --no-animate       Turn off the pop animation

  -h, --help             Show this help
`;

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...options });
  if (result.error?.code === 'ENOENT') throw new Error(`${command} was not found. Install ffmpeg to use --video: https://ffmpeg.org/download.html`);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed:\n${result.stderr.trim()}`);
  return result.stdout;
}

function videoSize(file) {
  const { streams } = JSON.parse(run('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'json', file]));
  if (!streams?.length) throw new Error(`No video found in ${file}`);
  const { width, height, side_data_list: side = [] } = streams[0];
  // Phone videos are often stored sideways with a rotation flag.
  const sideways = side.some((s) => Math.abs(s.rotation ?? 0) % 180 === 90);
  return sideways ? { width: height, height: width } : { width, height };
}

function burn(video, ass, out) {
  // Run in the folder holding the .ass file: its path then needs no escaping.
  const dir = mkdtempSync(join(tmpdir(), 'wordpop-'));
  try {
    writeFileSync(join(dir, 'captions.ass'), ass);
    run('ffmpeg', ['-v', 'error', '-y', '-i', resolve(video), '-vf', 'ass=captions.ass',
      '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', resolve(out)], { cwd: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const number = (value) => (value === undefined ? undefined : Number(value));

function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      video: { type: 'string', short: 'v' },
      force: { type: 'boolean', short: 'f' },
      mode: { type: 'string', short: 'm' },
      words: { type: 'string' },
      'max-chars': { type: 'string' },
      size: { type: 'string' },
      font: { type: 'string' },
      'font-size': { type: 'string' },
      color: { type: 'string' },
      highlight: { type: 'string' },
      outline: { type: 'string' },
      position: { type: 'string' },
      uppercase: { type: 'boolean' },
      'no-animate': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || !positionals.length) {
    console.log(HELP);
    if (!v.help) process.exitCode = 1;
    return;
  }
  if (positionals.length > 1) throw new Error('Give one input file at a time');
  const [input] = positionals;
  for (const file of [input, v.video]) {
    if (file && !existsSync(file)) throw new Error(`File not found: ${file}`);
  }

  const base = parsePath(v.video ?? input);
  const out = v.out ?? join(base.dir, base.name + (v.video ? '-captioned.mp4' : '.ass'));
  if ([input, v.video].some((file) => file && resolve(file) === resolve(out))) {
    throw new Error('The output file must be different from the input');
  }
  if (existsSync(out) && !v.force) throw new Error(`${out} already exists. Use --force to overwrite it`);

  let size = {};
  if (v.size) {
    const m = /^(\d+)x(\d+)$/i.exec(v.size);
    if (!m) throw new Error(`--size must look like 1080x1920, got "${v.size}"`);
    size = { width: Number(m[1]), height: Number(m[2]) };
  } else if (v.video) {
    size = videoSize(v.video);
  }

  const ass = convert(readFileSync(input, 'utf8'), {
    ...size,
    mode: v.mode,
    words: number(v.words),
    maxChars: number(v['max-chars']),
    font: v.font,
    fontSize: number(v['font-size']),
    color: v.color,
    highlight: v.highlight,
    outline: v.outline,
    position: v.position,
    uppercase: v.uppercase,
    animate: !v['no-animate'],
  });
  if (v.video) burn(v.video, ass, out);
  else writeFileSync(out, ass);
  console.log(`Saved ${out}`);
}

try {
  main();
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
