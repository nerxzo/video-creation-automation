# wordpop-captions

Turn subtitles or speech-to-text output into animated word-by-word captions for Shorts, Reels and TikTok.

![Demo: one word highlighted at a time](examples/demo.gif)

- **Works with plain SRT.** If the file has no word timings, they are estimated from word length and punctuation.
- **Uses real word timings when available**, from WebVTT or speech-to-text JSON.
- **Two styles:** one word at a time, or short groups with the current word coloured.
- **Handles languages written without spaces**, such as Chinese, Japanese and Thai.
- **No dependencies.** ffmpeg is only needed to burn captions into a video.

## Quick start

You need [Node.js](https://nodejs.org) 20 or newer. Run it straight from this repo:

```sh
npx https://github.com/nerxzo/video-creation-automation/archive/refs/heads/main.tar.gz captions.srt
```

This writes `captions.ass`, which video players such as VLC and mpv, and ffmpeg, can display.

To shorten the commands below, install it once:

```sh
npm install -g https://github.com/nerxzo/video-creation-automation/archive/refs/heads/main.tar.gz
```

## Examples

Burn captions into a video (needs [ffmpeg](https://ffmpeg.org/download.html) with libass):

```sh
wordpop-captions captions.srt --video clip.mp4
```

Show short groups in capitals, with the current word in green:

```sh
wordpop-captions captions.srt --video clip.mp4 --mode highlight --uppercase --highlight "#39FF14"
```

Use real word timings from Whisper:

```sh
whisper clip.mp4 --word_timestamps True --output_format json
wordpop-captions clip.json --video clip.mp4
```

## Supported input

| Format | Word timing |
|---|---|
| SRT | Estimated |
| WebVTT | Inline timestamps if present, otherwise estimated |
| Whisper and WhisperX JSON | From the file, estimated where missing |
| OpenAI transcription API (`verbose_json`) | From the file with word timestamps, otherwise estimated |
| ElevenLabs speech to text | From the file |
| whisper.cpp JSON | Estimated within each segment |

## Options

| Option | Default | Meaning |
|---|---|---|
| `-o, --out` | input name | Output file |
| `-v, --video` | | Burn the captions into this video |
| `-f, --force` | off | Overwrite the output file |
| `-m, --mode` | `pop` | `pop` or `highlight` |
| `--words` | `3` | Most words per group in highlight mode |
| `--max-chars` | `18` | Most characters per group in highlight mode |
| `--size` | `1080x1920`, or the video's size | Frame size |
| `--font` | `Arial` | Any installed font |
| `--font-size` | from the frame size | Size in pixels |
| `--color`, `--highlight`, `--outline` | `#FFFFFF`, `#FFE100`, `#000000` | Colours |
| `--position` | `bottom` | `top`, `middle` or `bottom` |
| `--uppercase` | off | Show words in capitals |
| `--no-animate` | off | Turn off the pop animation |

## Use it in code

```js
import { convert } from 'wordpop-captions';

const ass = convert(srtText, { mode: 'highlight', uppercase: true });
```

`parse(text)` returns the timed words, and `toAss(words, options)` turns words into an ASS file. Options use the same names as above in camelCase, with `width` and `height` in place of `--size`, and `animate: false` in place of `--no-animate`.

## Limits

- Estimated timings are close, not exact. Use speech-to-text JSON when words must match the voice precisely.
- YouTube's auto-generated VTT files repeat each line across cues, so words will appear twice. Use an SRT or JSON transcript instead.
- Emoji may appear without colour, depending on the player or ffmpeg build.

## Contributing

Bug reports and pull requests are welcome. Please include a short sample file that shows the problem. Run the tests with `npm test`.

## License

[MIT](LICENSE)
