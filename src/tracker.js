// Webcam in, face features out. All processing happens in this tab.
import { blinkScore, extractFeatures } from "./gaze-model.js";

const VERSION = "1.5.0";
const PACKAGE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}`;
const MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const CAMERA_ERRORS = {
  NotAllowedError: "The camera is blocked. Allow it in your browser's site settings, then try again.",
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

export class Tracker {
  #stream = null;
  #run = 0;

  constructor(video, { onFrame, onLost }) {
    this.video = video;
    this.onFrame = onFrame;
    this.onLost = onLost;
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
      if (video.readyState >= 2 && video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        const t = performance.now();
        this.onFrame(this.#read(landmarker.detectForVideo(video, t), t));
      }
      requestAnimationFrame(tick);
    };
    tick();
  }

  #read(result, t) {
    const landmarks = result.faceLandmarks[0];
    if (!landmarks) return { t, features: null, blink: 0 };
    const shapes = Object.fromEntries(
      (result.faceBlendshapes[0]?.categories ?? []).map((c) => [c.categoryName, c.score]),
    );
    return {
      t,
      features: extractFeatures(landmarks, this.video.videoWidth / this.video.videoHeight, shapes),
      blink: blinkScore(shapes),
    };
  }
}
