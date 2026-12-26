# Sonification cue clips

Short spoken words played during a graph sonification. They are recorded clips rather than
live browser speech because browser speech queues its utterances, so words spoken close
together drift away from the points they mark (see DAVAI-93).

Each word has its own voice so that words spoken close together stay distinguishable.

| File | Text given to `say` | Voice | Rate | Pitch |
|---|---|---|---|---|
| `start.mp3` | start | Eddy (English (US)) | 400 | 45 |
| `end.mp3` | end | Eddy (English (US)) | 400 | 45 |
| `mean.mp3` | mean | Piya | 280 | 45 |
| `median.mp3` | median | Daniel | 360 | 45 |
| `sd-lower.mp3` | S D lower | Samantha | 360 | 45 |
| `sd-upper.mp3` | S D upper | Samantha | 360 | 45 |

## How to make a clip

The clips come from the macOS `say` command, encoded with [ffmpeg](https://ffmpeg.org/) as
mono MP3 at 22,050 Hz and 32 kbps. Nothing is trimmed or edited afterward.

- **Voice** is the `-v` option. `say -v '?'` lists the voices installed on your Mac. More can
  be added in System Settings > Accessibility > Spoken Content > System Voice > Manage Voices.
- **Rate** is the `-r` option, in words per minute.
- **Pitch** is not an option. It is set by putting `[[pbas 45]]` at the start of the text.

```bash
say -v "Eddy (English (US))" -r 400 -o start.aiff "[[pbas 45]] start"
ffmpeg -i start.aiff -ac 1 -ar 22050 -b:a 32k start.mp3
```

The commands for the other clips differ only in the voice, rate and text:

```bash
say -v "Eddy (English (US))" -r 400 -o end.aiff "[[pbas 45]] end"
say -v Piya -r 280 -o mean.aiff "[[pbas 45]] mean"
say -v Daniel -r 360 -o median.aiff "[[pbas 45]] median"
say -v Samantha -r 360 -o sd-lower.aiff "[[pbas 45]] S D lower"
say -v Samantha -r 360 -o sd-upper.aiff "[[pbas 45]] S D upper"
```

To add a new cue, put the clip here and register it in
[`src/utils/cue-audio-player.ts`](../../utils/cue-audio-player.ts).

The space in "S D" matters: `say` reads "SD" differently.

## Where these settings come from

`start.mp3` was made with the command above. The settings for the mean, median and SD clips
are confirmed: regenerating them with these commands reproduces the committed files almost
exactly (waveform correlation 0.99 or better). `end.mp3` was matched the same way against every
installed voice. Eddy (English (US)) at 400 is the clear best match (0.96) but not an exact
one, so check a regenerated "end" by ear before replacing the committed file.
