<p align="center">
  <img src="assets/snake_icon.png" alt="Gesture Snake Logo" width="128" height="128" />
</p>

<h1 align="center">Gesture Snake</h1>

<p align="center">
  <strong>Modern AI Hand-Gesture Desktop Game</strong><br />
  Real-time webcam hand gesture control &bull; Built-in trainable k-NN AI model &bull; 4 live themes (including classic Nokia 3310 LCD) &bull; Particle effects, combo multipliers &amp; persistent high scores
</p>

## Launch

- Double-click the **Gesture Snake** shortcut on your Desktop, or
- Double-click `launch.bat`, or
- Run from terminal:
  ```powershell
  python app.py
  ```

## Features

- **Modern Dynamic UI & UX**: Smooth 60fps interpolated snake motion, glowing neon trails, particle bursts, combo streak multipliers, golden bonus orbs with shrinking ring timers, and gentle screen shake.
- **4 Switchable Themes**: `Cyber Neon`, `Nokia 3310`, `Solar Ember`, and `Frost Prism`.
- **Hybrid Hand Gesture AI**:
  - **MediaPipe 21-Landmark Hand Tracking** (when online) for crisp hand skeleton tracking & swipe/pose detection.
  - **Instant Offline Motion-Flow Tracker** (zero download fallback) that tracks directional hand swipes (`UP`, `DOWN`, `LEFT`, `RIGHT`) directly on the canvas.
- **Train Your Own AI Gesture Model**:
  - Click **Train AI** in the gesture panel to capture labeled samples for `UP`, `DOWN`, `LEFT`, `RIGHT`, and `PAUSE`.
  - Runs an instant **k-NN classifier with live hold-out accuracy**, saved directly to `models/gesture_model.json`.
- **Two Modes & Four Speeds**: `Wrap` (Nokia Snake II) or `Box` (solid walls), across `Chill`, `Arcade`, `Hyper`, and `Insane` speeds.
- **Persistent Leaderboards**: Top 5 scores per mode saved to `data/scores.json`.
- **Web Audio Synth SFX**: Dynamic combo-pitched arcade sound effects.

## Controls

| Input | Action |
| :--- | :--- |
| `Arrow Keys` / `WASD` | Steer snake |
| `Hand Swipe` / `Trained Pose` | Steer `UP` / `DOWN` / `LEFT` / `RIGHT` (or `PAUSE`) |
| `Space` / `P` | Pause / Resume (or Start from menu) |
| `Enter` | Start / Restart |
| `G` | Toggle Hand Gesture Camera |
| `T` | Cycle Visual Theme |
| `M` | Mute / Unmute SFX |
| `R` | Quick Restart |
