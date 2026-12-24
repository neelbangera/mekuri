// Spots reflections on glasses. An iris is normally dark apart from a small
// glint, so a large bright patch over it means the lens is hiding it and the
// tracker is guessing where that eye points.

// Same eye order as gaze-model.js: the reader's right eye, then their left.
const IRISES = [
  { centre: 468, ring: [469, 470, 471, 472] },
  { centre: 473, ring: [474, 475, 476, 477] },
];
const CHEEKS = [50, 280];
const SIZE = 24;
const MAX_BRIGHT = 0.18;

const luma = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** Share of the iris disc that is washed out. Pixels are a square RGBA crop. */
export function brightShare(pixels, size, skin) {
  const middle = (size - 1) / 2;
  let inside = 0;
  let bright = 0;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - middle, y - middle) > size / 2) continue;
      inside++;
      const value = luma(pixels, (y * size + x) * 4);
      if (value > 205 || (value > 150 && value > skin * 1.25)) bright++;
    }
  return bright / inside;
}

export class GlareMeter {
  constructor() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    this.context = canvas.getContext("2d", { willReadFrequently: true });
  }

  #crop(video, point, radius) {
    this.context.drawImage(
      video,
      point.x * video.videoWidth - radius, point.y * video.videoHeight - radius,
      radius * 2, radius * 2, 0, 0, SIZE, SIZE,
    );
    return this.context.getImageData(0, 0, SIZE, SIZE).data;
  }

  /** @returns [right, left], true where a reflection covers that iris. */
  read(video, landmarks) {
    return IRISES.map(({ centre, ring }, i) => {
      const c = landmarks[centre];
      const radius = Math.max(2, ...ring.map((r) => Math.hypot(
        (landmarks[r].x - c.x) * video.videoWidth,
        (landmarks[r].y - c.y) * video.videoHeight,
      )));
      const cheek = this.#crop(video, landmarks[CHEEKS[i]], radius);
      let skin = 0;
      for (let p = 0; p < cheek.length; p += 4) skin += luma(cheek, p) / (cheek.length / 4);
      return brightShare(this.#crop(video, c, radius), SIZE, skin) > MAX_BRIGHT;
    });
  }
}
