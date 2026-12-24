// Webcam in, face features out. All processing happens in this tab.
import { blinkScore, extractFeatures } from "./gaze-model.js";
import { GlareMeter } from "./glare.js";

const VERSION = "1.5.0";
const PACKAGE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}`;
const MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const CAMERA_ERRORS = {
  NotAllowedError: globalThis.location?.protocol === "app:"
    ? "The camera is blocked. Allow mekuri in System Settings, Privacy & Security, Camera, then reopen it."
    : "The camera is blocked. Allow it in your browser's site settings, then try again.",
  NotFoundError: "No camera was found.",
  NotReadableError: "Another app is using the camera. Close it, then try again.",
};

let landmarkerPromise = null;

async function loadLandmarker() {
  const { FaceLandmarker, FilesetResolver } = await import(`${PACKAGE}/vision_bundle.mjs`);
  const fileset = await FilesetResolver.forVisionTasks(`${PACKAGE}/wasm`);
  const create = (delegate) =>
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  return create("GPU").catch(() => create("CPU"));
}

function getLandmarker() {
  landmarkerPromise ??= loadLandmarker().catch((error) => {
    landmarkerPromise = null;
    throw new Error("The face tracker could not be downloaded. Check your connection, then try again.", { cause: error });
  });
  return landmarkerPromise;
}

function summarizeFace(landmarks) {
  const left = landmarks[234];
  const right = landmarks[454];
  const top = landmarks[10];
  const bottom = landmarks[152];
  const x = (left.x + right.x) / 2;
  const y = (top.y + bottom.y) / 2;
  const width = Math.abs(right.x - left.x);
  const height = Math.abs(bottom.y - top.y);
  const centered = x > 0.25 && x < 0.75 && y > 0.2 && y < 0.8;
  const tooFar = height < 0.22;
  const tooClose = height > 0.82;
  return { x, y, width, height, centered, tooFar, tooClose };
}

// Degrees, positive when the head leans towards the reader's left shoulder.
function tiltOf(landmarks, aspect) {
  const a = landmarks[234];
  const b = landmarks[454];
  return (Math.atan2(b.y - a.y, (b.x - a.x) * aspect) * 180) / Math.PI;
}

export class Tracker {
  #stream = null;
  #run = 0;
  #lastTimestamp = 0;
  #glare = new GlareMeter();

  constructor(video, { onFrame, onLost }) {
    this.video = video;
    this.onFrame = onFrame;
    this.onLost = onLost;
  }

  get stream() {
    return this.#stream;
  }

  async start() {
    this.stop();
    const run = this.#run;
    if (!navigator.mediaDevices?.getUserMedia)
      throw new Error("The camera only works on https or localhost.");

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (error) {
      throw new Error(CAMERA_ERRORS[error.name] ?? "The camera could not be started.", { cause: error });
    }
    const release = () => stream.getTracks().forEach((track) => track.stop());

    try {
      this.video.srcObject = stream;
      await this.video.play();
      const landmarker = await getLandmarker();
      // stop() was called while the camera or the model was loading.
      if (run !== this.#run) return release();
      this.#stream = stream;
      stream.getVideoTracks()[0].addEventListener("ended", () => {
        if (run !== this.#run) return;
        this.stop();
        this.onLost?.();
      });
      this.#loop(landmarker, run);
    } catch (error) {
      release();
      if (run === this.#run) throw error;
    }
  }

  stop() {
    this.#run++;
    this.#stream?.getTracks().forEach((track) => track.stop());
    this.#stream = null;
    this.video.srcObject = null;
  }

  #loop(landmarker, run) {
    let lastTime = -1;
    const tick = () => {
      if (run !== this.#run) return;
      const { video } = this;
      if (
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0 &&
        video.currentTime !== lastTime
      ) {
        lastTime = video.currentTime;
        const now = performance.now();
        // MediaPipe requires strictly increasing timestamps across calls.
        const ts = Math.max(this.#lastTimestamp + 1, Math.floor(now));
        this.#lastTimestamp = ts;
        let result = null;
        try {
          result = landmarker.detectForVideo(video, ts);
        } catch {
          // Transient frame decode issue; keep the loop alive for the next frame.
        }
        if (result) this.onFrame(this.#read(result, now));
      }
      requestAnimationFrame(tick);
    };
    tick();
  }

  #read(result, t) {
    const landmarks = result.faceLandmarks?.[0];
    if (!landmarks) return { t, features: null, blink: 0, face: null, tilt: null };
    const shapes = Object.fromEntries(
      (result.faceBlendshapes?.[0]?.categories ?? []).map((c) => [c.categoryName, c.score]),
    );
    const matrix = result.facialTransformationMatrixes?.[0]?.data ?? null;
    const aspect = this.video.videoWidth / this.video.videoHeight;
    return {
      t,
      features: extractFeatures(landmarks, aspect, shapes, matrix),
      blink: blinkScore(shapes),
      glare: this.#glare.read(this.video, landmarks),
      face: summarizeFace(landmarks),
      tilt: tiltOf(landmarks, aspect),
    };
  }
}
