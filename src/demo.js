// A five-page comic drawn in SVG, so there is something to read straight away.
// It is original, reads right to left, and includes a splash and a spread.

const INK = "#111113";
const RED = "#e4002b";

const text = (x, y, lines, size = 30, extra = "") =>
  `<text x="${x}" y="${y}" text-anchor="middle" font-family="Avenir Next, Segoe UI, sans-serif" font-weight="700" font-size="${size}" fill="${INK}" ${extra}>${lines
    .map((line, i) => `<tspan x="${x}" dy="${i ? size * 1.2 : 0}">${line}</tspan>`)
    .join("")}</text>`;

const bubble = (x, y, rx, ry, lines, size = 28) =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="#fff" stroke="${INK}" stroke-width="5"/>` +
  text(x, y - ((lines.length - 1) * size * 1.2) / 2 + size * 0.35, lines, size);

// The hero: an eyeball with limbs. (lx, ly) is where it looks, from -1 to 1.
const eyeball = (x, y, r, lx = 0, ly = 0, { lid = 0, arms = "down" } = {}) => {
  const ix = x + lx * r * 0.42;
  const iy = y + ly * r * 0.42;
  const reach = { up: -0.8, down: 0.7, out: 0 }[arms] * r;
  const limb = (d) =>
    `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${r * 0.09}" stroke-linecap="round"/>`;
  return [
    limb(`M${x - r * 0.95} ${y + r * 0.2} q${-r * 0.4} ${reach * 0.3} ${-r * 0.55} ${reach}`),
    limb(`M${x + r * 0.95} ${y + r * 0.2} q${r * 0.4} ${reach * 0.3} ${r * 0.55} ${reach}`),
    limb(`M${x - r * 0.35} ${y + r * 0.9} v${r * 0.55} h${-r * 0.2}`),
    limb(`M${x + r * 0.35} ${y + r * 0.9} v${r * 0.55} h${r * 0.2}`),
    `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="${INK}" stroke-width="${r * 0.07}"/>`,
    `<circle cx="${ix}" cy="${iy}" r="${r * 0.44}" fill="${RED}"/>`,
    `<circle cx="${ix}" cy="${iy}" r="${r * 0.22}" fill="${INK}"/>`,
    `<circle cx="${ix - r * 0.15}" cy="${iy - r * 0.16}" r="${r * 0.1}" fill="#fff"/>`,
    lid
      ? `<path d="M${x - r} ${y} A${r} ${r} 0 0 1 ${x + r} ${y} Q${x} ${y - r * (1 - lid * 1.6)} ${x - r} ${y}Z" fill="${INK}"/>`
      : "",
  ].join("");
};

const speedLines = (cx, cy, inner, outer, count) =>
  Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2;
    const start = inner * (1 + 0.25 * Math.abs(Math.sin(i * 7.3)));
    const half = 0.012 + 0.01 * Math.abs(Math.sin(i * 3.1));
    const at = (a, d) => `${cx + Math.cos(a) * d},${cy + Math.sin(a) * d}`;
    return `<polygon points="${at(angle, start)} ${at(angle - half, outer)} ${at(angle + half, outer)}" fill="${INK}"/>`;
  }).join("");

let clipId = 0;
const panel = (x, y, w, h, content, fill = "#fff") => {
  const id = `c${clipId++}`;
  return `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}"/></clipPath>
    <g clip-path="url(#${id})"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>${content}</g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${INK}" stroke-width="6"/>`;
};

const page = (content, width = 800) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="1160" viewBox="0 0 ${width} 1160">
    <defs><pattern id="tone" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><circle cx="6" cy="6" r="2.6" fill="${INK}"/></pattern></defs>
    <rect width="${width}" height="1160" fill="#fff"/>${content}</svg>`;

const TONE = "url(#tone)";

const PAGES = [
  () => page(
    panel(30, 30, 740, 400,
      eyeball(235, 235, 120, 0.5, 0.3, { lid: 0.35 }) +
      bubble(545, 185, 185, 105, ["I have read nine", "hundred volumes."]), TONE) +
    panel(410, 450, 360, 320,
      eyeball(590, 660, 62, -0.6, 0.4) +
      bubble(590, 525, 150, 55, ["And my thumb…"])) +
    panel(30, 450, 360, 320,
      bubble(210, 610, 150, 95, ["…is so tired", "of turning", "pages."])) +
    panel(30, 790, 740, 340,
      speedLines(230, 960, 170, 900, 70) +
      eyeball(230, 940, 95, 0, 0, { arms: "up" }) +
      bubble(565, 950, 165, 85, ["I don't even", "have a thumb!"], 32))),
  () => page(
    panel(410, 30, 360, 350,
      eyeball(590, 270, 62, 0.2, -0.8) +
      bubble(590, 110, 155, 62, ["What if the page", "just knew?"])) +
    panel(30, 30, 360, 350, bubble(210, 205, 130, 75, ["Knew what?"], 32), TONE) +
    panel(30, 400, 740, 330,
      eyeball(200, 550, 78, 0.8, 0) +
      bubble(520, 565, 210, 95, ["That I had reached", "the last panel."], 32)) +
    panel(410, 750, 360, 380, bubble(590, 940, 145, 80, ["Which is", "where, exactly?"]), TONE) +
    panel(30, 750, 360, 380,
      eyeball(210, 1000, 72, 0, 0.1, { arms: "out" }) +
      bubble(210, 845, 150, 62, ["Here. Look at me", "for a moment."], 26))),
  () => page(
    panel(30, 30, 740, 1100,
      speedLines(400, 620, 300, 1000, 110) +
      eyeball(400, 620, 210, 0, 0, { arms: "up" }) +
      text(400, 220, ["めくり!!"], 150, `stroke="#fff" stroke-width="24" paint-order="stroke"`) +
      bubble(400, 1035, 190, 62, ["It turned!"], 44))),
  () => page(
    panel(830, 30, 740, 540,
      eyeball(1010, 330, 110, 0.7, 0.2) +
      bubble(1330, 210, 200, 95, ["A wide one! Start", "on the right page…"], 32)) +
    panel(830, 590, 740, 540,
      eyeball(1010, 890, 110, 0, 0.9) +
      bubble(1330, 860, 190, 85, ["…go all the", "way down…"], 32), TONE) +
    panel(30, 30, 740, 540,
      eyeball(560, 330, 110, -0.8, -0.3, { arms: "out" }) +
      bubble(230, 240, 170, 85, ["…then hop", "over here."], 32), TONE) +
    panel(30, 590, 740, 540,
      eyeball(520, 890, 110, -0.8, 0.5) +
      bubble(215, 930, 150, 75, ["And done."], 36)), 1600),
  () => page(
    panel(30, 30, 740, 620,
      eyeball(400, 440, 120, 0, -0.5, { arms: "up" }) +
      bubble(400, 165, 270, 95, ["Now feed me your own.", "A folder or a CBZ will do."], 32)) +
    panel(30, 670, 740, 460,
      eyeball(230, 880, 100, 0, 0.3, { lid: 0.6 }) +
      text(560, 930, ["おわり"], 96), TONE)),
];

export const demoPages = () =>
  PAGES.map((draw, i) => ({
    name: `demo/${i + 1}.svg`,
    blob: new Blob([draw()], { type: "image/svg+xml" }),
  }));
