/*
 * Gesture Snake — Hybrid AI Hand Gesture Engine
 * 1) Loads MediaPipe Hands (21 3D landmarks) from CDN if reachable for crisp
 *    skeleton tracking, index-finger swipe detection, and pose classification.
 * 2) Automatically falls back to a zero-dependency built-in Optical Motion-Flow
 *    tracker so UP / DOWN / LEFT / RIGHT hand swipes work 100% offline.
 * 3) Includes a real client-side k-NN AI Gesture Trainer with leave-one-out
 *    cross-validation accuracy scoring, persisted via /api/model.
 */

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

class GestureEngine {
  constructor(opts) {
    this.video = opts.video;
    this.canvas = opts.canvas;
    this.ctx = this.canvas.getContext("2d");
    this.workCanvas = opts.workCanvas;
    this.workCtx = this.workCanvas.getContext("2d", { willReadFrequently: true });

    this.onGesture = opts.onGesture || (() => {});
    this.onStatus = opts.onStatus || (() => {});
    this.onConfidence = opts.onConfidence || (() => {});

    this.running = false;
    this.stream = null;
    this.rafId = null;

    this.engineType = "standby"; // "mediapipe" | "motion" | "standby"
    this.gestureMode = "hybrid"; // "hybrid" | "swipe" | "pose"
    this.sensitivity = 3; // 1 (strict) .. 5 (very sensitive)

    // MediaPipe internals
    this.mpHands = null;
    this.mpBusy = false;
    this.lastLandmarks = null;
    this.smoothLandmarks = null;
    this.lastHandSeenAt = 0;
    this.palmHistory = [];
    this.lastZoneDir = null;
    this.handPosture = "NONE";
    this.openPalmHoldStart = 0;

    // Motion-flow + YCbCr skin fusion fallback internals
    this.prevGray = null;
    this.motionTrail = [];
    this.lastMotionVec = { dx: 0, dy: 0, energy: 0 };

    // Cooldown, stability lock, reversal suppression & CV telemetry
    this.lastTriggerAt = 0;
    this.lastTriggerDir = null;
    this.lastLockedDir = null;
    this.candidateDir = null;
    this.candidateStreak = 0;
    this.lastSwipeDir = null;
    this.lastSwipeAt = 0;
    this.cooldownMs = 280;
    this.sameDirCooldownMs = 680;
    this.reversalBlockMs = 520;
    this.lastPoseLabel = null;
    this.poseStreak = 0;
    this.arrowFlash = null;
    this.lastPointVec = null;
    this.fps = 0;
    this._fpsFrames = 0;
    this._fpsLast = performance.now();

    // Trainable k-NN AI Model
    this.samples = []; // { label, vec, source }
    this.modelTrained = false;
    this.modelAccuracy = null;
    this.lastFeatureVec = null;
    this.loadSavedModel();
  }

  async loadSavedModel() {
    try {
      const res = await fetch("/api/model", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.samples) && data.samples.length > 0) {
        this.samples = data.samples;
        this.modelTrained = Boolean(data.trained);
        this.modelAccuracy = data.accuracy ?? null;
      }
    } catch {
      try {
        const raw = localStorage.getItem("gsnake_model");
        if (raw) {
          const data = JSON.parse(raw);
          this.samples = data.samples || [];
          this.modelTrained = Boolean(data.trained);
          this.modelAccuracy = data.accuracy ?? null;
        }
      } catch {}
    }
  }

  getCounts() {
    const counts = { UP: 0, DOWN: 0, LEFT: 0, RIGHT: 0, PAUSE: 0 };
    for (const s of this.samples) {
      if (counts[s.label] !== undefined) counts[s.label]++;
    }
    return counts;
  }

  _logDebug(event, details = {}) {
    fetch("/api/log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, ...details, ua: navigator.userAgent.slice(0, 80) }),
    }).catch(() => {});
  }

  async _openCameraStream() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw Object.assign(new Error("WebRTC getUserMedia not supported in this context"), {
        name: "UnsupportedError",
      });
    }

    const attempts = [
      { video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
      { video: true, audio: false },
    ];

    let lastErr = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
        this._logDebug("getUserMedia_retry", {
          constraints,
          errName: err?.name,
          errMsg: err?.message,
        });
        // Stop retrying if permission was explicitly denied
        if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
          break;
        }
      }
    }

    // Try opening each enumerated videoinput device directly (helps Windows Studio Effects cameras)
    if (
      lastErr?.name !== "NotAllowedError" &&
      lastErr?.name !== "PermissionDeniedError" &&
      navigator.mediaDevices.enumerateDevices
    ) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const cams = devices.filter((d) => d.kind === "videoinput");
        this._logDebug("video_devices", {
          count: cams.length,
          labels: cams.map((c) => c.label || c.deviceId.slice(0, 8)),
        });
        for (const cam of cams) {
          try {
            return await navigator.mediaDevices.getUserMedia({
              video: { deviceId: { exact: cam.deviceId } },
              audio: false,
            });
          } catch (err) {
            lastErr = err;
          }
        }
      } catch {}
    }

    throw lastErr || new Error("Unable to open webcam stream");
  }

  async start() {
    if (this.running) return true;
    try {
      this.onStatus("Requesting camera…", "LOADING");
      this.stream = await this._openCameraStream();
      this.video.setAttribute("playsinline", "");
      this.video.muted = true;
      this.video.srcObject = this.stream;
      await this.video.play();

      this._logDebug("camera_started", {
        w: this.video.videoWidth,
        h: this.video.videoHeight,
      });

      this.running = true;
      this.prevGray = null;
      this.palmHistory = [];
      this.motionTrail = [];

      // Start immediately with offline motion engine so user has zero wait,
      // then seamlessly upgrade to MediaPipe 21-landmark tracking if CDN loads.
      this.engineType = "motion";
      this.onStatus("Motion AI active (loading Hand AI…)", "MOTION AI");
      this._loop();
      this._tryLoadMediaPipe();
      return true;
    } catch (err) {
      this.running = false;
      this.engineType = "standby";
      const name = err?.name || "Error";
      const msg = err?.message || String(err);
      this._logDebug("camera_failed", { errName: name, errMsg: msg });

      let friendly = `Camera error (${name})`;
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        friendly = "Permission denied — allow camera in browser";
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        friendly = "No webcam detected (check Fn camera switch)";
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        friendly = "Camera busy — close other video apps";
      } else if (name === "OverconstrainedError") {
        friendly = "Camera resolution mismatch — retry";
      }
      this.onStatus(friendly, name === "NotAllowedError" ? "BLOCKED" : "NO CAMERA");
      return false;
    }
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.video.srcObject = null;
    this.lastLandmarks = null;
    this.engineType = "standby";
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.onStatus("Camera off • Click Enable", "STANDBY");
    this.onConfidence(0);
  }

  _tryLoadMediaPipe() {
    if (this.mpHands) {
      if (this.running) {
        this.engineType = "mediapipe";
        this.onStatus("MediaPipe Hand AI active", "HAND AI 21PT");
      }
      return;
    }

    const loadScript = (src) =>
      new Promise((resolve, reject) => {
        if (window.Hands) return resolve();
        const s = document.createElement("script");
        s.src = src;
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error("CDN failed"));
        document.head.appendChild(s);
      });

    const base = "https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240";
    loadScript(`${base}/hands.js`)
      .then(() => {
        if (!window.Hands || !this.running) return;
        const hands = new window.Hands({
          locateFile: (file) => `${base}/${file}`,
        });
        hands.setOptions({
          maxNumHands: 1,
          modelComplexity: 0,
          minDetectionConfidence: 0.48,
          minTrackingConfidence: 0.45,
        });
        hands.onResults((results) => this._onMediaPipeResults(results));
        this.mpHands = hands;
        this.mpFirstHandLogged = false;
        this.engineType = "mediapipe";
        this._logDebug("mediapipe_loaded", { ok: true });
        this.onStatus("MediaPipe 21-pt AI active • Move hand UP/DOWN/LEFT/RIGHT", "HAND AI 21PT");
      })
      .catch((err) => {
        this._logDebug("mediapipe_load_failed", { errMsg: err?.message || String(err) });
        if (this.running) {
          this.engineType = "motion";
          this.onStatus("Offline Motion-Flow AI active", "MOTION AI");
        }
      });
  }

  _loop() {
    if (!this.running) return;
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;

    if (vw > 0 && vh > 0) {
      const cw = this.canvas.width;
      const ch = this.canvas.height;

      // Mirror camera feed for natural feel
      this.ctx.save();
      this.ctx.scale(-1, 1);
      this.ctx.drawImage(this.video, -cw, 0, cw, ch);
      this.ctx.restore();

      // Only run offline motion-flow fallback when MediaPipe is NOT active.
      // (Running both at once caused phantom MOTION triggers on 1-frame hand drops
      //  and burned extra CPU.)
      if (this.engineType !== "mediapipe") {
        this._processMotionFrame();
      } else {
        this.motionTrail = [];
      }

      if (this.engineType === "mediapipe" && this.mpHands && !this.mpBusy) {
        this.mpBusy = true;
        this.mpHands
          .send({ image: this.video })
          .catch((err) => {
            if (!this._mpErrLogged) {
              this._mpErrLogged = true;
              this._logDebug("mediapipe_send_error", { errMsg: err?.message || String(err) });
            }
          })
          .finally(() => {
            this.mpBusy = false;
          });
      }

      // Draw subtle 4-zone directional guide (UP/DOWN/LEFT/RIGHT wedges + neutral center)
      this._drawZoneGuide();

      if (this.engineType === "mediapipe" && this.lastLandmarks) {
        this._drawHandSkeleton(this.lastLandmarks);
      } else {
        this._drawMotionOverlay();
      }

      // Update & draw real-time CV HUD telemetry (FPS, posture, lock state)
      this._fpsFrames++;
      const nowT = performance.now();
      if (nowT - this._fpsLast >= 500) {
        this.fps = Math.round((this._fpsFrames * 1000) / (nowT - this._fpsLast));
        this._fpsFrames = 0;
        this._fpsLast = nowT;
      }
      this._drawTelemetryHUD();

      // Draw brief directional flash arrow inside preview
      this._drawArrowFlash();
    }

    this.rafId = requestAnimationFrame(() => this._loop());
  }

  // -------------------------------------------------------------------------
  // Zero-Training AI Hand Direction Classifier (Index Pointing / Palm Tilt)
  // -------------------------------------------------------------------------

  _classifyPointDirection(lms) {
    // Detect extended fingers relative to MCP/PIP joints (y increases downward)
    const wrist = lms[0];
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const scale = Math.max(0.02, dist(wrist, lms[9]));

    const indexExtended = dist(wrist, lms[8]) > dist(wrist, lms[6]) * 1.16;
    const middleExtended = dist(wrist, lms[12]) > dist(wrist, lms[10]) * 1.15;
    const ringExtended = dist(wrist, lms[16]) > dist(wrist, lms[14]) * 1.15;
    const pinkyExtended = dist(wrist, lms[20]) > dist(wrist, lms[18]) * 1.15;

    const extCount =
      (indexExtended ? 1 : 0) +
      (middleExtended ? 1 : 0) +
      (ringExtended ? 1 : 0) +
      (pinkyExtended ? 1 : 0);

    // Direction vector from index MCP (5) -> index tip (8) OR wrist (0) -> middle tip (12)
    const base = indexExtended && extCount <= 2 ? lms[5] : wrist;
    const tip = indexExtended && extCount <= 2 ? lms[8] : lms[12];
    const dx = (tip.x - base.x) / scale;
    const dy = (tip.y - base.y) / scale;
    const mag = Math.hypot(dx, dy);

    this.lastPointVec = { base, tip, dx, dy, extCount };

    // Require clear directional intent (avoid neutral center jitter)
    const minLen = indexExtended && extCount <= 2 ? 0.58 : 1.05;
    if (mag < minLen) return null;

    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const dominance = Math.max(absX, absY) / Math.max(0.01, Math.min(absX, absY));
    if (dominance < 1.35) return null;

    let label;
    if (absX > absY) {
      label = dx > 0 ? "RIGHT" : "LEFT";
    } else {
      label = dy > 0 ? "DOWN" : "UP";
    }
    const conf = Math.min(0.98, 0.58 + (mag / (minLen * 1.9)) * 0.25 + Math.min(0.15, (dominance - 1.35) * 0.08));
    return { label, confidence: conf };
  }

  _smoothLandmarksEMA(raw) {
    // Rock-solid adaptive EMA with deadzone freeze:
    // Micro-jitter (< 0.012) is completely frozen so holding still produces ZERO drift.
    if (!this.smoothLandmarks || this.smoothLandmarks.length !== raw.length) {
      this.smoothLandmarks = raw.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
      return this.smoothLandmarks;
    }
    for (let i = 0; i < raw.length; i++) {
      const prev = this.smoothLandmarks[i];
      const delta = Math.hypot(raw[i].x - prev.x, raw[i].y - prev.y);
      if (delta < 0.012) continue; // freeze micro-jitter completely
      const a = delta > 0.07 ? 0.58 : delta > 0.03 ? 0.30 : 0.14;
      prev.x += (raw[i].x - prev.x) * a;
      prev.y += (raw[i].y - prev.y) * a;
      prev.z += ((raw[i].z || 0) - prev.z) * a;
    }
    return this.smoothLandmarks;
  }

  _analyzeHandPosture(lms) {
    const wrist = lms[0];
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const scale = Math.max(0.02, dist(wrist, lms[9]));
    const indexExt = dist(wrist, lms[8]) > dist(wrist, lms[6]) * 1.16;
    const middleExt = dist(wrist, lms[12]) > dist(wrist, lms[10]) * 1.15;
    const ringExt = dist(wrist, lms[16]) > dist(wrist, lms[14]) * 1.15;
    const pinkyExt = dist(wrist, lms[20]) > dist(wrist, lms[18]) * 1.15;
    const thumbExt = dist(lms[17], lms[4]) > dist(lms[17], lms[2]) * 1.18;
    const pinchDist = dist(lms[4], lms[8]) / scale;

    const fingers =
      (indexExt ? 1 : 0) + (middleExt ? 1 : 0) + (ringExt ? 1 : 0) + (pinkyExt ? 1 : 0);
    if (pinchDist < 0.36 && middleExt) return { name: "PINCH", fingers, indexExt, scale };
    if (fingers === 0 && !thumbExt) return { name: "FIST", fingers, indexExt, scale };
    if (fingers === 4 && thumbExt) return { name: "OPEN PALM", fingers, indexExt, scale };
    if (indexExt && fingers <= 2) return { name: "POINTING", fingers, indexExt, scale };
    return { name: "HAND", fingers, indexExt, scale };
  }

  // -------------------------------------------------------------------------
  // MediaPipe 21-Landmark Hand Tracking
  // -------------------------------------------------------------------------

  _onMediaPipeResults(results) {
    if (!this.running) return;
    const lms = results.multiHandLandmarks && results.multiHandLandmarks[0];
    if (!lms) {
      this.lastLandmarks = null;
      this.smoothLandmarks = null;
      this.lastPointVec = null;
      this.lastZoneDir = null;
      this.handPosture = "NONE";
      this.openPalmHoldStart = 0;
      this.palmHistory = [];
      this.poseStreak = 0;
      this.onConfidence(0);
      return;
    }

    // Mirror x so coordinates match preview, then apply adaptive EMA smoothing
    const rawMirrored = lms.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z || 0 }));
    const mirrored = this._smoothLandmarksEMA(rawMirrored);
    this.lastLandmarks = mirrored;
    this.lastHandSeenAt = performance.now();

    if (!this.mpFirstHandLogged) {
      this.mpFirstHandLogged = true;
      this._logDebug("mediapipe_first_hand", { ok: true });
    }

    // Classify posture (OPEN PALM / POINTING / FIST / PINCH)
    const posture = this._analyzeHandPosture(mirrored);
    this.handPosture = posture.name;

    // Track ONLY the index finger (landmarks 5 -> 6 -> 7 -> 8) so curled fingers never interfere
    const indexTip = mirrored[8];
    const indexPip = mirrored[6];
    const indexMcp = mirrored[5];
    const wrist = mirrored[0];
    const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const indexExtended = dist2(wrist, indexTip) > dist2(wrist, indexPip) * 1.12;

    // Hold OPEN PALM ("Hi!") inside the center circle for 550ms to toggle Pause
    const palmZone = this._getZoneDirection(mirrored[9].x, mirrored[9].y);
    if (posture.name === "OPEN PALM" && !palmZone) {
      const now = performance.now();
      if (!this.openPalmHoldStart) this.openPalmHoldStart = now;
      if (now - this.openPalmHoldStart >= 550) {
        this.openPalmHoldStart = 0;
        this._emit("PAUSE", 0.94, "HI PALM");
        return;
      }
    } else {
      this.openPalmHoldStart = 0;
    }

    // If index finger is curled down (fist / resting), act as neutral clutch (zero turns)
    if (!indexExtended) {
      this.palmHistory = [];
      this.lastZoneDir = null;
      this.lastPointVec = null;
      this.handPosture = posture.name === "FIST" ? "FIST" : "INDEX CURLED";
      this.onConfidence(10);
      return;
    }

    this.handPosture = "INDEX LOCK";

    // Index fingertip controls 4-zone position steering directly
    this.lastZoneDir = this._getZoneDirection(indexTip.x, indexTip.y);

    // Update index fingertip motion trail (used for both drawing & swipes)
    const now = performance.now();
    this.palmHistory.push({ x: indexTip.x, y: indexTip.y, t: now });
    while (this.palmHistory.length > 0 && now - this.palmHistory[0].t > 320) {
      this.palmHistory.shift();
    }

    // Extract normalized 42-D feature vector for k-NN AI model
    const feat = this._extractLandmarkFeatures(mirrored);
    this.lastFeatureVec = { vec: feat, source: "landmark" };

    // 1) Custom trained k-NN Pose Classification (highest priority when trained)
    if ((this.gestureMode === "pose" || this.gestureMode === "hybrid") && this.modelTrained) {
      const pred = this.predict(feat, "landmark");
      if (pred && pred.confidence >= 0.64) {
        this.onConfidence(Math.round(pred.confidence * 100));
        if (pred.label === this.lastPoseLabel) {
          this.poseStreak++;
          if (this.poseStreak === 4 && pred.label !== this.lastLockedDir) {
            this.lastLockedDir = pred.label;
            this._emit(pred.label, pred.confidence, "AI POSE");
          }
        } else {
          this.lastPoseLabel = pred.label;
          this.poseStreak = 1;
        }
        if (this.gestureMode === "pose") return;
      } else {
        this.poseStreak = 0;
      }
    }

    // 2) Deliberate Index Fingertip Swipe (requires real displacement + velocity)
    if (this.gestureMode === "swipe" || this.gestureMode === "hybrid") {
      if (this.palmHistory.length >= 3) {
        const first = this.palmHistory[0];
        const last = this.palmHistory[this.palmHistory.length - 1];
        const dtSec = Math.max(0.05, (last.t - first.t) / 1000);
        const dx = last.x - first.x;
        const dy = last.y - first.y;
        const mag = Math.hypot(dx, dy);
        const speed = mag / dtSec;

        const thresh = [0.24, 0.195, 0.16, 0.125, 0.095][this.sensitivity - 1];
        const minSpeed = [0.72, 0.62, 0.52, 0.42, 0.34][this.sensitivity - 1];
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        const dominant = Math.max(absX, absY) >= Math.min(absX, absY) * 1.55;
        const conf = Math.min(1, mag / (thresh * 1.5));

        if (mag >= thresh && speed >= minSpeed && dominant) {
          const dir = absX > absY ? (dx > 0 ? "RIGHT" : "LEFT") : dy > 0 ? "DOWN" : "UP";
          this.onConfidence(Math.round(Math.min(1, 0.72 + conf * 0.27) * 100));
          this.lastLockedDir = dir;
          this.candidateDir = dir;
          this.candidateStreak = 0;
          this._emit(dir, Math.min(0.99, 0.76 + conf * 0.23), "INDEX SWIPE", true);
          this.palmHistory = [{ x: last.x, y: last.y, t: now }];
          return;
        }
      }
      if (this.gestureMode === "swipe") {
        // In pure Swipe mode, holding still fires ZERO events!
        this.onConfidence(0);
        return;
      }
    }

    // 3) Statue-Stable 4-Zone Steering (fires ONLY on a stable direction CHANGE)
    //    Single source of truth — never fights with INDEX DIR angle jitter!
    if (this.gestureMode === "pose" || this.gestureMode === "hybrid") {
      if (!this.lastZoneDir) {
        // Returned to neutral center: unlock so next move fires cleanly
        this.candidateDir = null;
        this.candidateStreak = 0;
        this.lastLockedDir = null;
        this.onConfidence(0);
        return;
      }

      const targetDir = this.lastZoneDir.label;
      if (targetDir === this.lastLockedDir) {
        // Finger is sitting still in the already-active direction -> STAY ROCK SOLID!
        this.candidateDir = targetDir;
        this.candidateStreak = 0;
        this.onConfidence(Math.round(this.lastZoneDir.confidence * 100));
        return;
      }

      // Require 8 consecutive stable frames (~220ms) before switching direction
      if (targetDir === this.candidateDir) {
        this.candidateStreak++;
        if (this.candidateStreak >= 8) {
          this.lastLockedDir = targetDir;
          this.candidateStreak = 0;
          this.onConfidence(Math.round(this.lastZoneDir.confidence * 100));
          this._emit(targetDir, this.lastZoneDir.confidence, "INDEX ZONE");
        }
      } else {
        this.candidateDir = targetDir;
        this.candidateStreak = 1;
      }
    }
  }

  _extractLandmarkFeatures(lms) {
    // Translation- and scale-invariant 42-D vector relative to wrist (landmark 0)
    const wx = lms[0].x;
    const wy = lms[0].y;
    const scale = Math.max(
      0.01,
      Math.hypot(lms[9].x - wx, lms[9].y - wy)
    );
    const vec = [];
    for (let i = 0; i < lms.length; i++) {
      vec.push((lms[i].x - wx) / scale);
      vec.push((lms[i].y - wy) / scale);
    }
    return vec;
  }

  // -------------------------------------------------------------------------
  // Built-in Offline Optical Motion-Flow Tracker (Fallback + Zero-Download)
  // -------------------------------------------------------------------------

  _processMotionFrame() {
    const ww = this.workCanvas.width;
    const wh = this.workCanvas.height;

    this.workCtx.save();
    this.workCtx.scale(-1, 1);
    this.workCtx.drawImage(this.video, -ww, 0, ww, wh);
    this.workCtx.restore();

    const frame = this.workCtx.getImageData(0, 0, ww, wh).data;
    const gray = new Float32Array(ww * wh);
    for (let i = 0; i < ww * wh; i++) {
      const idx = i * 4;
      gray[i] = frame[idx] * 0.299 + frame[idx + 1] * 0.587 + frame[idx + 2] * 0.114;
    }

    if (!this.prevGray) {
      this.prevGray = gray;
      return;
    }

    let sumX = 0;
    let sumY = 0;
    let count = 0;
    let skinWeightSum = 0;
    const diffThresh = [34, 28, 22, 17, 13][this.sensitivity - 1];

    // Computer Vision: YCbCr skin-tone weighted motion mask ignores shadows/walls
    const grid = new Array(8).fill(0);
    for (let y = 2; y < wh - 2; y += 2) {
      for (let x = 2; x < ww - 2; x += 2) {
        const i = y * ww + x;
        const d = Math.abs(gray[i] - this.prevGray[i]);
        if (d > diffThresh) {
          const pIdx = i * 4;
          const r = frame[pIdx];
          const g = frame[pIdx + 1];
          const b = frame[pIdx + 2];
          const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
          const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
          const isSkin = cb >= 77 && cb <= 129 && cr >= 131 && cr <= 178;
          const w = isSkin ? 2.4 : 0.7;

          sumX += x * w;
          sumY += y * w;
          skinWeightSum += w;
          count++;
          const col = Math.min(3, Math.floor((x / ww) * 4));
          const row = y < wh / 2 ? 0 : 1;
          grid[row * 4 + col] += w;
        }
      }
    }
    this.prevGray = gray;

    const now = performance.now();
    const minPixels = [90, 65, 45, 32, 22][this.sensitivity - 1];

    if (count > minPixels && skinWeightSum > 0) {
      const cx = sumX / skinWeightSum / ww;
      const cy = sumY / skinWeightSum / wh;
      this.motionTrail.push({ x: cx, y: cy, t: now });
      while (this.motionTrail.length > 0 && now - this.motionTrail[0].t > 240) {
        this.motionTrail.shift();
      }

      // Normalize grid feature vector for offline k-NN training
      const gSum = Math.max(1, grid.reduce((a, b) => a + b, 0));
      const normGrid = grid.map((v) => v / gSum);
      const first = this.motionTrail[0];
      const dx = cx - first.x;
      const dy = cy - first.y;

      this.lastMotionVec = { dx, dy, cx, cy, energy: Math.min(1, count / 450) };

      if (this.engineType !== "mediapipe" || !this.lastLandmarks) {
        this.lastFeatureVec = {
          vec: [...normGrid, cx, cy, dx * 3, dy * 3],
          source: "motion",
        };
      }

      // If MediaPipe isn't active, drive controls with motion-flow
      const shouldDrive = this.engineType === "motion";
      if (shouldDrive) {
        if ((this.gestureMode === "pose" || this.gestureMode === "hybrid") && this.modelTrained) {
          const pred = this.predict(this.lastFeatureVec.vec, "motion");
          if (pred && pred.confidence >= 0.65) {
            this.onConfidence(Math.round(pred.confidence * 100));
            this._emit(pred.label, pred.confidence, "AI POSE");
            if (this.gestureMode === "pose") return;
          }
        }

        if (this.gestureMode === "swipe" || this.gestureMode === "hybrid") {
          const mag = Math.hypot(dx, dy);
          const swipeThresh = [0.22, 0.17, 0.13, 0.095, 0.07][this.sensitivity - 1];
          const conf = Math.min(1, mag / (swipeThresh * 1.5));
          this.onConfidence(Math.round(conf * 100));
          const absX = Math.abs(dx);
          const absY = Math.abs(dy);
          const dominant = Math.max(absX, absY) >= Math.min(absX, absY) * 1.25;
          if (this.motionTrail.length >= 2 && mag >= swipeThresh && dominant) {
            const dir = absX > absY ? (dx > 0 ? "RIGHT" : "LEFT") : dy > 0 ? "DOWN" : "UP";
            this._emit(dir, Math.min(0.96, 0.65 + conf * 0.3), "MOTION", true);
            this.motionTrail = [];
          }
        }
      }
    } else {
      while (this.motionTrail.length > 0 && now - this.motionTrail[0].t > 240) {
        this.motionTrail.shift();
      }
      this.lastMotionVec.energy *= 0.78;
      if (this.engineType === "motion") {
        this.onConfidence(Math.round(this.lastMotionVec.energy * 35));
      }
    }
  }

  _emit(label, confidence, source, isSwipe = false) {
    const now = performance.now();
    const opp = { UP: "DOWN", DOWN: "UP", LEFT: "RIGHT", RIGHT: "LEFT" };
    // Suppress accidental return-stroke bounce right after a swipe
    if (isSwipe && this.lastSwipeDir && opp[this.lastSwipeDir] === label && now - this.lastSwipeAt < this.reversalBlockMs) {
      return;
    }
    const waitMs = label === this.lastTriggerDir ? this.sameDirCooldownMs : this.cooldownMs;
    if (now - this.lastTriggerAt < waitMs) return;
    this.lastTriggerAt = now;
    this.lastTriggerDir = label;
    if (isSwipe) {
      this.lastSwipeDir = label;
      this.lastSwipeAt = now;
    }
    this.arrowFlash = { label, until: now + 380 };
    this.onGesture(label, confidence, source);
  }

  // -------------------------------------------------------------------------
  // Trainable k-NN AI Gesture Model
  // -------------------------------------------------------------------------

  captureSample(label) {
    if (!this.running || !this.lastFeatureVec) return false;
    this.samples.push({
      label,
      vec: this.lastFeatureVec.vec.slice(),
      source: this.lastFeatureVec.source,
    });
    return true;
  }

  predict(vec, source) {
    const pool = this.samples.filter((s) => s.source === source && s.vec.length === vec.length);
    if (pool.length < 3) return null;

    const dists = pool.map((s) => {
      let sum = 0;
      for (let i = 0; i < vec.length; i++) {
        const d = vec[i] - s.vec[i];
        sum += d * d;
      }
      return { label: s.label, dist: Math.sqrt(sum) };
    });
    dists.sort((a, b) => a.dist - b.dist);

    const k = Math.min(5, dists.length);
    const votes = {};
    let totalW = 0;
    for (let i = 0; i < k; i++) {
      const w = 1 / (dists[i].dist + 0.08);
      votes[dists[i].label] = (votes[dists[i].label] || 0) + w;
      totalW += w;
    }

    let bestLabel = null;
    let bestW = 0;
    for (const [label, w] of Object.entries(votes)) {
      if (w > bestW) {
        bestW = w;
        bestLabel = label;
      }
    }
    return bestLabel ? { label: bestLabel, confidence: bestW / totalW } : null;
  }

  async trainAndSave() {
    if (this.samples.length < 6) {
      return { ok: false, error: "Capture at least 6 samples across 2+ gestures." };
    }
    const labels = new Set(this.samples.map((s) => s.label));
    if (labels.size < 2) {
      return { ok: false, error: "Capture samples for at least 2 different labels." };
    }

    // Leave-one-out cross-validation accuracy
    let correct = 0;
    let total = 0;
    for (let i = 0; i < this.samples.length; i++) {
      const target = this.samples[i];
      const others = this.samples.filter(
        (s, idx) => idx !== i && s.source === target.source && s.vec.length === target.vec.length
      );
      if (others.length < 2) continue;

      const dists = others
        .map((s) => {
          let sum = 0;
          for (let j = 0; j < s.vec.length; j++) {
            const d = target.vec[j] - s.vec[j];
            sum += d * d;
          }
          return { label: s.label, dist: Math.sqrt(sum) };
        })
        .sort((a, b) => a.dist - b.dist);

      const k = Math.min(3, dists.length);
      const votes = {};
      for (let m = 0; m < k; m++) {
        votes[dists[m].label] = (votes[dists[m].label] || 0) + 1 / (dists[m].dist + 0.08);
      }
      const pred = Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0];
      if (pred === target.label) correct++;
      total++;
    }

    const accuracy = total > 0 ? Math.round((correct / total) * 100) : 100;
    this.modelTrained = true;
    this.modelAccuracy = accuracy;

    const payload = {
      trained: true,
      accuracy,
      trainedAt: new Date().toISOString(),
      samples: this.samples,
    };

    try {
      localStorage.setItem("gsnake_model", JSON.stringify(payload));
    } catch {}

    let savedRemote = false;
    try {
      const res = await fetch("/api/model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      savedRemote = res.ok;
    } catch {}

    return { ok: true, accuracy, count: this.samples.length, savedRemote };
  }

  async clearModel() {
    this.samples = [];
    this.modelTrained = false;
    this.modelAccuracy = null;
    try {
      localStorage.removeItem("gsnake_model");
      await fetch("/api/model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ samples: [], trained: false, accuracy: null }),
      });
    } catch {}
  }

  // -------------------------------------------------------------------------
  // Canvas Overlay Visuals
  // -------------------------------------------------------------------------

  _getZoneDirection(nx, ny) {
    // Strict 4-zone wedges with hysteresis margin so diagonals never flicker
    const dx = nx - 0.5;
    const dy = ny - 0.5;
    const deadzone = [0.24, 0.21, 0.18, 0.15, 0.12][this.sensitivity - 1];
    const r = Math.hypot(dx, dy);
    if (r < deadzone) return null;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const dominance = Math.max(absX, absY) / Math.max(0.01, Math.min(absX, absY));
    // Diagonal dead-band: keep locked direction if hovering near the 45° border
    if (dominance < 1.45) {
      if (this.lastLockedDir) {
        return { label: this.lastLockedDir, confidence: 0.72 };
      }
      return null;
    }
    const label = absX > absY ? (dx > 0 ? "RIGHT" : "LEFT") : dy > 0 ? "DOWN" : "UP";
    const conf = Math.min(0.98, 0.65 + (r - deadzone) * 1.1);
    return { label, confidence: conf };
  }

  _drawZoneGuide() {
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const cx = cw / 2;
    const cy = ch / 2;
    const deadzone = [0.24, 0.21, 0.18, 0.15, 0.12][this.sensitivity - 1];
    const r = Math.min(cw, ch) * deadzone;
    const accent =
      getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#22f3a8";
    const active = this.lastZoneDir && this.lastLandmarks ? this.lastZoneDir.label : null;

    ctx.save();
    // Diagonal X separating UP / DOWN / LEFT / RIGHT wedges
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(cw, ch);
    ctx.moveTo(cw, 0);
    ctx.lineTo(0, ch);
    ctx.stroke();

    // Neutral center circle
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = active ? "rgba(255,255,255,0.22)" : accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Highlight active wedge label
    const labels = [
      { key: "UP", text: "▲", x: cx, y: 18 },
      { key: "DOWN", text: "▼", x: cx, y: ch - 18 },
      { key: "LEFT", text: "◀", x: 18, y: cy },
      { key: "RIGHT", text: "▶", x: cw - 18, y: cy },
    ];
    ctx.font = "bold 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const item of labels) {
      ctx.fillStyle = active === item.key ? accent : "rgba(255,255,255,0.38)";
      ctx.fillText(item.text, item.x, item.y);
    }

    // Open-palm ("Hi!") Pause charge ring in center
    if (this.openPalmHoldStart > 0) {
      const pct = Math.min(1, (performance.now() - this.openPalmHoldStart) / 550);
      ctx.beginPath();
      ctx.arc(cx, cy, r + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawTelemetryHUD() {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = "bold 9px Consolas, monospace";
    ctx.textBaseline = "top";
    const lockText =
      this.engineType === "mediapipe" && this.lastLandmarks
        ? `${this.lastLockedDir ? "LOCK " + this.lastLockedDir : this.handPosture} • ${this.fps} FPS`
        : this.engineType === "mediapipe"
          ? `SCANNING • ${this.fps} FPS`
          : `SKIN FLOW • ${this.fps} FPS`;
    const padX = 6;
    const tw = ctx.measureText(lockText).width + padX * 2;
    ctx.fillStyle = "rgba(6, 10, 18, 0.72)";
    ctx.fillRect(8, 8, tw, 17);
    ctx.fillStyle =
      this.engineType === "mediapipe" && this.lastLandmarks ? "#22f3a8" : "#cbd5e1";
    ctx.fillText(lockText, 8 + padX, 12);
    ctx.restore();
  }

  _drawHandSkeleton(lms) {
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#22f3a8";
    const indexEdges = new Set(["5-6", "6-7", "7-8"]);

    ctx.save();
    // Dim non-index skeleton softly so focus stays locked on index finger
    for (const [a, b] of HAND_CONNECTIONS) {
      const key = `${a}-${b}`;
      if (indexEdges.has(key)) continue;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = 1.2;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.moveTo(lms[a].x * cw, lms[a].y * ch);
      ctx.lineTo(lms[b].x * cw, lms[b].y * ch);
      ctx.stroke();
    }

    // Highlight index finger bone chain brightly (5 -> 6 -> 7 -> 8)
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3.5;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(lms[5].x * cw, lms[5].y * ch);
    ctx.lineTo(lms[6].x * cw, lms[6].y * ch);
    ctx.lineTo(lms[7].x * cw, lms[7].y * ch);
    ctx.lineTo(lms[8].x * cw, lms[8].y * ch);
    ctx.stroke();

    // Index fingertip glowing ribbon trail
    if (this.palmHistory.length >= 2) {
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.strokeStyle = "#ffffff";
      ctx.shadowColor = accent;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      this.palmHistory.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x * cw, p.y * ch);
        else ctx.lineTo(p.x * cw, p.y * ch);
      });
      ctx.stroke();
    }

    // Draw glowing targeting reticle on Index Fingertip ONLY (landmark 8)
    const tipX = lms[8].x * cw;
    const tipY = lms[8].y * ch;
    const locked = this.handPosture === "INDEX LOCK";
    ctx.shadowColor = locked ? accent : "transparent";
    ctx.shadowBlur = locked ? 14 : 0;
    ctx.strokeStyle = locked ? accent : "rgba(255,255,255,0.45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(tipX, tipY, locked ? 10 : 7, 0, Math.PI * 2);
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.fillStyle = locked ? "#ffffff" : "rgba(255,255,255,0.5)";
    ctx.beginPath();
    ctx.arc(tipX, tipY, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawMotionOverlay() {
    if (this.motionTrail.length < 2) return;
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#22f3a8";

    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.shadowColor = accent;
    ctx.shadowBlur = 10;

    ctx.beginPath();
    this.motionTrail.forEach((p, idx) => {
      const x = p.x * cw;
      const y = p.y * ch;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    const tip = this.motionTrail[this.motionTrail.length - 1];
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(tip.x * cw, tip.y * ch, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawArrowFlash() {
    if (!this.arrowFlash) return;
    const now = performance.now();
    if (now > this.arrowFlash.until) {
      this.arrowFlash = null;
      return;
    }
    const alpha = Math.max(0, (this.arrowFlash.until - now) / 380);
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const icons = { UP: "▲", DOWN: "▼", LEFT: "◀", RIGHT: "▶", PAUSE: "⏸" };
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#22f3a8";

    ctx.save();
    ctx.globalAlpha = alpha * 0.92;
    ctx.fillStyle = accent;
    ctx.font = "bold 54px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,0,0,0.85)";
    ctx.shadowBlur = 16;
    ctx.fillText(icons[this.arrowFlash.label] || "", cw / 2, ch / 2);
    ctx.restore();
  }
}

window.GestureEngine = GestureEngine;
