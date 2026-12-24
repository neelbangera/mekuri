// Runs inside the browser before the app does. Replaces the webcam with a
// drawing of a face whose irises point at window.__look (window pixels), so the
// real face tracker can be tested without a person or a camera.
export function installSyntheticFace() {
  window.__look = { x: innerWidth / 2, y: innerHeight / 2 };
  window.__face = { visible: true, shut: false, dx: 0, dy: 0, glare: [], roll: 0 };

  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const g = canvas.getContext("2d");
  const ellipse = (x, y, rx, ry, fill, rotation = 0) => {
    g.beginPath();
    g.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
    g.fillStyle = fill;
    g.fill();
  };
  const glow = (x, y, r, colour) => {
    const shade = g.createRadialGradient(x, y, 0, x, y, r);
    shade.addColorStop(0, colour);
    shade.addColorStop(1, "transparent");
    g.fillStyle = shade;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };

  const gaze = { x: 0, y: 0 };
  function eye(cx, cy, side) {
    const w = 38;
    const open = window.__face.shut ? 1 : 15 - gaze.y * 4;
    const almond = () => {
      g.beginPath();
      g.moveTo(cx - w, cy + 2);
      g.quadraticCurveTo(cx, cy - open * 2, cx + w, cy + 2);
      g.quadraticCurveTo(cx, cy + open * 1.6, cx - w, cy + 2);
      g.closePath();
    };
    glow(cx, cy - 8, 62, "rgba(110,60,40,0.35)");
    g.save();
    almond();
    g.fillStyle = "#f4efec";
    g.fill();
    g.clip();
    // The camera sees a mirror image: looking right moves the iris left.
    const ix = cx - gaze.x * 13;
    const iy = cy + gaze.y * 7;
    ellipse(ix, iy, 15, 15, "#4b2f1f");
    ellipse(ix, iy, 7, 7, "#0a0605");
    ellipse(ix - 4, iy - 5, 2.5, 2.5, "#ffffff");
    g.restore();
    g.lineWidth = 4;
    g.strokeStyle = "#2b1710";
    g.beginPath();
    g.moveTo(cx - w, cy + 2);
    g.quadraticCurveTo(cx, cy - open * 2, cx + w, cy + 2);
    g.stroke();
    g.lineWidth = 11;
    g.lineCap = "round";
    g.strokeStyle = "#3a2218";
    g.beginPath();
    g.moveTo(cx - 44 * side, cy - 34);
    g.quadraticCurveTo(cx + 8 * side, cy - 58, cx + 48 * side, cy - 38);
    g.stroke();
  }

  function draw() {
    // Eyes jump quickly but not instantly.
    const target = {
      x: (window.__look.x / innerWidth) * 2 - 1,
      y: (window.__look.y / innerHeight) * 2 - 1,
    };
    gaze.x += (target.x - gaze.x) * 0.5;
    gaze.y += (target.y - gaze.y) * 0.5;

    const backdrop = g.createLinearGradient(0, 0, 1280, 720);
    backdrop.addColorStop(0, "#8d9aa5");
    backdrop.addColorStop(1, "#5f6b75");
    g.fillStyle = backdrop;
    g.fillRect(0, 0, 1280, 720);
    if (window.__face.visible) {
      g.save();
      const sway = performance.now() / 1000;
      g.translate(
        640 + window.__face.dx + Math.sin(sway * 0.7) * 2,
        350 + window.__face.dy + Math.cos(sway * 0.9) * 2,
      );
      g.rotate((window.__face.roll * Math.PI) / 180);
      ellipse(0, -30, 188, 232, "#2d1a12"); // hair
      g.fillStyle = "#c98f70";
      g.fillRect(-62, 150, 124, 160); // neck
      ellipse(0, 345, 300, 110, "#35506b"); // shoulders
      ellipse(-158, 20, 20, 42, "#cf9675");
      ellipse(158, 20, 20, 42, "#cf9675");
      const skin = g.createRadialGradient(-30, -30, 30, 0, 20, 230);
      skin.addColorStop(0, "#f0c3a5");
      skin.addColorStop(0.7, "#dca484");
      skin.addColorStop(1, "#b87a5c");
      ellipse(0, 20, 155, 200, skin);
      glow(-85, 75, 55, "rgba(220,110,90,0.35)");
      glow(85, 75, 55, "rgba(220,110,90,0.35)");
      eye(-66, -10, -1);
      eye(66, -10, 1);
      // Reflections on glasses: [the reader's right lens, their left lens].
      [-66, 66].forEach((x, i) => {
        if (window.__face.glare[i]) ellipse(x + 4, -8, 30, 17, "rgba(250,252,255,0.96)", -0.3);
      });
      glow(20, 40, 38, "rgba(120,65,45,0.4)"); // nose
      glow(0, 60, 24, "rgba(255,225,205,0.8)");
      ellipse(-15, 76, 8, 5, "#7a4433");
      ellipse(15, 76, 8, 5, "#7a4433");
      ellipse(0, 128, 48, 14, "#b4564e"); // mouth
      g.lineWidth = 3;
      g.strokeStyle = "#7c322d";
      g.beginPath();
      g.moveTo(-48, 127);
      g.quadraticCurveTo(0, 134, 48, 127);
      g.stroke();
      glow(0, 158, 30, "rgba(120,65,45,0.25)");
      g.restore();
    }
    requestAnimationFrame(draw);
  }
  draw();
  window.__faceImage = () => canvas.toDataURL("image/jpeg");

  Object.defineProperty(MediaDevices.prototype, "getUserMedia", {
    configurable: true,
    value: async () => canvas.captureStream(30),
  });
}
