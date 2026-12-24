<p align="center">
  <img src="docs/banner.png" alt="mekuri. Manga that turns its own pages." width="100%">
</p>

<p align="center">
  <b>A hands-free manga reader for your browser and your webcam.</b><br>
  Finish the last panel, or just tilt your head. The page turns.
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="#three-ways-to-turn-a-page">Modes</a> ·
  <a href="#shortcuts">Shortcuts</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#how-well-it-works">How well it works</a>
</p>

<p align="center">
  <img src="docs/demo.gif" alt="A red dot follows the reader down a comic page. It rests on the last panel, a ring fills, and the page turns by itself." width="820">
  <br>
  <sub>The built-in demo comic, recorded in mouse mode so you can see where the reader is looking.</sub>
</p>

## Get started

You need [Node](https://nodejs.org) 20.12 or newer. There is nothing to install or build.

```sh
npm start
```

Open **http://localhost:8123** and drop in a CBZ, a ZIP, a folder or some images.
No manga handy? Press **Read the demo**.

To go straight to a book, pass its folder. Subfolders become chapters.

```sh
npm start -- "/path/to/manga"
```

## Three ways to turn a page

| | How it works | Best for |
| --- | --- | --- |
| **Use my head** | Tilt towards the next page to go on, the other way to go back. No calibration. | Glasses, dim rooms, everyone else |
| **Use my eyes** | Look at 13 dots once, then read. It turns when you reach the last panel. | No glasses, even light |
| **Use my mouse** | Your pointer stands in for your eyes. | Trying it without a camera |

### How the eye mode decides

<img src="docs/how-it-works.png" alt="1. Read down the page. 2. Rest on the last panel. 3. The page turns." width="100%">

Webcam gaze is too rough to follow single panels, so it checks that you travelled
down the page, then waits for your eyes to rest where the last panel is. How long it
waits depends on how fast you read that page.

Look back up to cancel. If it turns too soon, go back a page and it will be more
patient from then on.

## Made for manga

- **Right to left** by default, with left to right one setting away.
- **Two-page spreads** that keep the cover, wide pages and chapter breaks on their own.
- **Remembers your page** in every book, and your eye calibration for each window size.
- **Glasses aware.** It checks each lens for glare, can follow whichever eye it can
  see, and pauses if it can't see enough. **I wear glasses** in Settings dims the pages
  to cut reflections.
- **Shows its working.** Turn on the gaze dot and turn zone to see what it sees.

## Shortcuts

| Key | Action | Key | Action |
| :---: | --- | :---: | --- |
| <kbd>←</kbd> <kbd>→</kbd> | Turn pages | <kbd>H</kbd> | Head mode |
| <kbd>Space</kbd> | Next page | <kbd>M</kbd> | Mouse mode |
| <kbd>Home</kbd> <kbd>End</kbd> | First or last page | <kbd>C</kbd> | Re-centre your eyes |
| <kbd>D</kbd> | One page or two | <kbd>R</kbd> | Recalibrate your eyes |
| <kbd>F</kbd> | Full screen | <kbd>P</kbd> | Pause tracking |

## Privacy

**Your pages and webcam video never leave your computer.** There are no accounts
and no analytics.

The first time you use the camera, the page downloads
[MediaPipe](https://ai.google.dev/edge/mediapipe) and its face model from jsDelivr
and Google. MediaPipe can send usage metrics to Google, so a content security policy
in `index.html` blocks connections to anywhere else.

## How well it works

**Head mode is the reliable one.** A tilt is big and easy for a webcam to see.

**Eye mode is experimental.** Webcams see very little eye movement, and glasses, poor
light or moving your head all make it worse. Automated tests use simulated readers and
a drawn face, so they show that the logic holds together, not how accurate it will be
for you. In simulation with typical webcam error:

| Page | Turned too early | Never turned |
| --- | ---: | ---: |
| Ordinary pages | 2–6% | up to 1.3% |
| Full-page splashes | 8.5% | 9.3% |

CBR (RAR) files are not supported. Convert them to CBZ first.

## Under the hood

Plain JavaScript modules, with no framework and no build step.

| File | Job |
| --- | --- |
| [`src/tracker.js`](src/tracker.js) | Webcam in, face features out |
| [`src/gaze-model.js`](src/gaze-model.js) | Learns where you are looking from the calibration dots |
| [`src/glare.js`](src/glare.js) | Spots reflections on glasses |
| [`src/turn-detector.js`](src/turn-detector.js) | Decides when you have finished a page |
| [`src/tilt.js`](src/tilt.js) | Turns head tilts into page turns |

```sh
npm test                          # page turns, gaze model and simulated readers
npm run simulate                  # table of early, late and missed turns
npm install && npm run test:e2e   # the whole app in Chrome, with a drawn face as the webcam
```

## Licence

[MIT](LICENSE). Includes [fflate](https://github.com/101arrowz/fflate), also MIT.
MediaPipe is Apache 2.0.

<p align="center"><sub><b>めくり</b> (<i>mekuri</i>): the turning of a page.</sub></p>
