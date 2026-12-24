# mekuri

A manga reader that turns the page when your eyes reach the last panel. It uses
an ordinary webcam and runs in the browser.

めくり (*mekuri*) means turning a page.

## Run it

You need [Node](https://nodejs.org) 20.12 or newer. There is nothing to install or build.

```sh
npm start
```

Open http://localhost:8123, open a CBZ, some images or a folder (or the built-in
demo), and press **Use my eyes**. Calibration asks you to look at a few dots.

To open a folder of images straight away, pass it in. Subfolders become chapters:

```sh
npm start -- "/path/to/manga"
```

It remembers the page you were on in each book.

**Use my mouse** treats the pointer as your gaze, so you can try it without a camera.

| Key | Action |
| --- | --- |
| <kbd>←</kbd> <kbd>→</kbd> | Turn pages |
| <kbd>Space</kbd> | Next page |
| <kbd>P</kbd> | Pause |
| <kbd>C</kbd> | Re-centre if tracking has drifted |
| <kbd>F</kbd> | Full screen |

## How it decides

Webcam gaze is too rough to follow single panels, so it asks three questions:

1. Did your eyes travel down the page?
2. Are they resting where the last panel is? That is bottom left, or bottom
   right in left-to-right mode.
3. Have they rested there long enough, given how fast you read this page?

A ring fills just before the page turns. Look back up to cancel. If it turned too
soon, go back a page and it will wait a little longer from then on. The wait can
also be changed in Settings.

## Privacy

Your pages and webcam video stay on your computer. The page downloads
[MediaPipe](https://ai.google.dev/edge/mediapipe) and its face model from jsDelivr
and Google. MediaPipe can send usage metrics to Google, so a content security
policy in `index.html` blocks connections to anywhere else.

## Tests

```sh
npm test             # page-turn logic, gaze model and simulated readers
npm run simulate     # table of early, late and missed turns
npm install && npm run test:e2e   # the whole app in Chrome, with a drawn face as the webcam
```

**This has only been tested on synthetic readers, not on a real person.** The
simulation makes up both the reading behaviour and the webcam error, so it shows
that the logic holds together, not how accurate it will be for you. In it, with
typical webcam error, about 2–6% of ordinary pages turned too early and up to
about 1% never turned.

## Known limits

- Full-page splashes are the weakest case. In simulation with typical webcam
  error, 8% turned early and 9% never turned.
- Poor lighting, glasses glare or moving your head will make it worse.
- CBR (RAR) files are not supported. Convert them to CBZ first.

## Licence

MIT. Includes [fflate](https://github.com/101arrowz/fflate), also MIT. MediaPipe
is Apache 2.0 and is downloaded when you turn on eye tracking.
