/*
 * Gesture Snake — Dynamic 60fps Game Engine & UI Controller
 * Features interpolated neon visuals, classic Nokia 3310 pixel mode,
 * particle bursts, floating combo popups, bonus orbs, top-5 leaderboards,
 * and seamless hybrid keyboard + AI hand gesture input.
 */

(() => {
  const COLS = 24;
  const ROWS = 18;
  const CELL = 28; // 24*28 = 672, 18*28 = 504

  const DIRS = {
    UP: { x: 0, y: -1 },
    DOWN: { x: 0, y: 1 },
    LEFT: { x: -1, y: 0 },
    RIGHT: { x: 1, y: 0 },
  };
  const OPPOSITE = { UP: "DOWN", DOWN: "UP", LEFT: "RIGHT", RIGHT: "LEFT" };

  const SPEEDS = [
    { name: "CHILL", ms: 168, pts: 10 },
    { name: "ARCADE", ms: 122, pts: 15 },
    { name: "HYPER", ms: 88, pts: 25 },
    { name: "INSANE", ms: 62, pts: 40 },
  ];

  const SENS_LABELS = ["Low", "Gentle", "Medium", "High", "Ultra"];

  // DOM References
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const scoreVal = document.getElementById("scoreVal");
  const bestVal = document.getElementById("bestVal");
  const comboVal = document.getElementById("comboVal");
  const lenVal = document.getElementById("lenVal");
  const bonusMeter = document.getElementById("bonusMeter");
  const bonusFill = document.getElementById("bonusFill");

  const menuOverlay = document.getElementById("menuOverlay");
  const pauseOverlay = document.getElementById("pauseOverlay");
  const gameOverOverlay = document.getElementById("gameOverOverlay");

  const finalScore = document.getElementById("finalScore");
  const finalBest = document.getElementById("finalBest");
  const finalCombo = document.getElementById("finalCombo");
  const recordBadge = document.getElementById("recordBadge");
  const lbMode = document.getElementById("lbMode");
  const leaderboardList = document.getElementById("leaderboardList");

  const stateChip = document.getElementById("stateChip");
  const lastInputChip = document.getElementById("lastInputChip");
  const modeLabel = document.getElementById("modeLabel");
  const speedLabel = document.getElementById("speedLabel");
  const soundIcon = document.getElementById("soundIcon");

  const camToggleBtn = document.getElementById("camToggleBtn");
  const camPlaceholder = document.getElementById("camPlaceholder");
  const engineStatus = document.getElementById("engineStatus");
  const engineBadge = document.getElementById("engineBadge");
  const gestureToast = document.getElementById("gestureToast");
  const confVal = document.getElementById("confVal");
  const confFill = document.getElementById("confFill");
  const sensSlider = document.getElementById("sensSlider");
  const sensVal = document.getElementById("sensVal");

  const accBadge = document.getElementById("accBadge");
  const modelStatus = document.getElementById("modelStatus");
  const trainerTip = document.getElementById("trainerTip");

  const audio = new ArcadeAudio();

  // State
  let theme = localStorage.getItem("gsnake_theme") || "neon";
  let mode = localStorage.getItem("gsnake_mode") || "wrap"; // "wrap" | "box"
  let speedIdx = Number(localStorage.getItem("gsnake_speed") ?? 1);
  if (Number.isNaN(speedIdx) || speedIdx < 0 || speedIdx >= SPEEDS.length) speedIdx = 1;

  let gameState = "menu"; // "menu" | "playing" | "paused" | "gameover"
  let snake = [];
  let prevSnake = [];
  let direction = "RIGHT";
  let dirQueue = [];
  let food = null;
  let bonus = null;
  let bonusTicks = 0;
  const BONUS_MAX_TICKS = 36;

  let score = 0;
  let foodsEaten = 0;
  let combo = 1;
  let maxCombo = 1;
  let lastEatAt = 0;
  let newRecord = false;

  let particles = [];
  let popups = [];
  let shakeMag = 0;

  let lastFrameAt = performance.now();
  let tickAccum = 0;
  let pulseTime = 0;

  let scoresDB = { wrap: [], box: [], best: { wrap: 0, box: 0 } };
  let activeTrainLabel = "UP";
  let captureTimer = null;
  let lastGameOverAt = 0;

  // Theme helper
  function getVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function applyTheme(next) {
    theme = next;
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("gsnake_theme", next);
    document.querySelectorAll("#themeGroup .pill").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.theme === next);
    });
  }

  // Persistence (Local Backend + localStorage fallback)
  async function loadScores() {
    try {
      const res = await fetch("/api/scores", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data && data.best) {
          scoresDB = data;
          updateHUD();
          return;
        }
      }
    } catch {}
    try {
      const raw = localStorage.getItem("gsnake_scores");
      if (raw) scoresDB = JSON.parse(raw);
    } catch {}
    updateHUD();
  }

  async function persistScores() {
    try {
      localStorage.setItem("gsnake_scores", JSON.stringify(scoresDB));
    } catch {}
    try {
      await fetch("/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scoresDB),
      });
    } catch {}
  }

  function recordScore() {
    if (score <= 0) return;
    const entry = {
      score,
      combo: maxCombo,
      speed: SPEEDS[speedIdx].name,
      date: new Date().toLocaleDateString(),
    };
    const list = scoresDB[mode] || [];
    list.push(entry);
    list.sort((a, b) => b.score - a.score);
    scoresDB[mode] = list.slice(0, 5);
    if (score > (scoresDB.best[mode] || 0)) {
      scoresDB.best[mode] = score;
      newRecord = true;
    }
    persistScores();
  }

  function renderLeaderboard() {
    lbMode.textContent = mode.toUpperCase();
    const list = scoresDB[mode] || [];
    leaderboardList.innerHTML = "";
    if (list.length === 0) {
      leaderboardList.innerHTML = `<li><span>No scores yet</span><strong>—</strong></li>`;
      return;
    }
    list.forEach((item, i) => {
      const li = document.createElement("li");
      li.innerHTML = `<span>#${i + 1} &bull; ${item.speed}</span><strong>${item.score}</strong>`;
      leaderboardList.appendChild(li);
    });
  }

  // Heartbeat so Python desktop server shuts down cleanly when window closes
  setInterval(() => {
    fetch("/api/heartbeat", { method: "POST" }).catch(() => {});
  }, 5000);

  // Hand Gesture AI Engine
  const gesture = new GestureEngine({
    video: document.getElementById("webcamVideo"),
    canvas: document.getElementById("camCanvas"),
    workCanvas: document.getElementById("motionWork"),
    onGesture: (label, conf, src) => {
      highlightDirection(label);
      gestureToast.textContent = `${label} • ${src} ${Math.round(conf * 100)}%`;
      lastInputChip.textContent = `INPUT: ${src} ${label}`;

      if (label === "PAUSE") {
        if (gameState === "playing" || gameState === "paused") {
          togglePause();
        }
        return;
      }

      if (gameState === "menu") {
        startGame();
        queueDirection(label);
        return;
      }
      if (gameState === "gameover") {
        if (performance.now() - lastGameOverAt < 1200) return;
        startGame();
        return;
      }
      if (gameState === "playing") {
        queueDirection(label);
      }
    },
    onStatus: (text, badge) => {
      engineStatus.textContent = text;
      engineBadge.textContent = badge;
    },
    onConfidence: (pct) => {
      confVal.textContent = `${pct}%`;
      confFill.style.width = `${pct}%`;
    },
  });

  function highlightDirection(dir) {
    document.querySelectorAll(".dir-pill").forEach((el) => {
      if (el.dataset.dir === dir) {
        el.classList.add("lit");
        setTimeout(() => el.classList.remove("lit"), 240);
      }
    });
  }

  function updateModelUI() {
    const counts = gesture.getCounts();
    ["UP", "DOWN", "LEFT", "RIGHT", "PAUSE"].forEach((lbl) => {
      const el = document.getElementById(`cnt-${lbl}`);
      if (el) el.textContent = counts[lbl] || 0;
    });
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (gesture.modelTrained && gesture.modelAccuracy !== null) {
      accBadge.textContent = `ACC ${gesture.modelAccuracy}%`;
      modelStatus.textContent = `Trained on ${total} samples (saved)`;
    } else if (total > 0) {
      accBadge.textContent = `${total} SAMPLES`;
      modelStatus.textContent = `Ready to train (${total} samples)`;
    } else {
      accBadge.textContent = "k-NN";
      modelStatus.textContent = "Pre-calibrated swipe active";
    }
  }

  // Init demo snake for lively background canvas
  function initDemoSnake() {
    const cx = Math.floor(COLS / 2);
    const cy = Math.floor(ROWS / 2);
    snake = [
      { x: cx + 2, y: cy + 2 },
      { x: cx + 1, y: cy + 2 },
      { x: cx, y: cy + 2 },
      { x: cx - 1, y: cy + 2 },
      { x: cx - 2, y: cy + 2 },
      { x: cx - 2, y: cy + 1 },
      { x: cx - 2, y: cy },
    ];
    prevSnake = snake.map((p) => ({ ...p }));
    food = { x: cx + 5, y: cy + 2 };
    direction = "RIGHT";
  }

  function startGame() {
    const cx = Math.floor(COLS / 2);
    const cy = Math.floor(ROWS / 2);
    snake = [
      { x: cx, y: cy },
      { x: cx - 1, y: cy },
      { x: cx - 2, y: cy },
    ];
    prevSnake = snake.map((p) => ({ ...p }));
    direction = "RIGHT";
    dirQueue = [];
    score = 0;
    foodsEaten = 0;
    combo = 1;
    maxCombo = 1;
    lastEatAt = 0;
    newRecord = false;
    bonus = null;
    bonusTicks = 0;
    particles = [];
    popups = [];
    tickAccum = 0;
    shakeMag = 0;

    spawnFood();
    gameState = "playing";
    stateChip.textContent = "PLAYING";
    menuOverlay.classList.add("hidden");
    pauseOverlay.classList.add("hidden");
    gameOverOverlay.classList.add("hidden");
    audio.playStart();
    updateHUD();
  }

  function togglePause() {
    if (gameState === "playing") {
      gameState = "paused";
      stateChip.textContent = "PAUSED";
      pauseOverlay.classList.remove("hidden");
      audio.playPause();
    } else if (gameState === "paused") {
      gameState = "playing";
      stateChip.textContent = "PLAYING";
      pauseOverlay.classList.add("hidden");
      tickAccum = 0;
      audio.playTurn();
    }
  }

  function returnToMenu() {
    gameState = "menu";
    stateChip.textContent = "READY";
    pauseOverlay.classList.add("hidden");
    gameOverOverlay.classList.add("hidden");
    menuOverlay.classList.remove("hidden");
    bonus = null;
    initDemoSnake();
    updateHUD();
  }

  function queueDirection(next) {
    if (!DIRS[next]) return;
    const last = dirQueue.length > 0 ? dirQueue[dirQueue.length - 1] : direction;
    if (next === last || next === OPPOSITE[last]) return;
    if (dirQueue.length < 2) {
      dirQueue.push(next);
      if (gameState === "playing") audio.playTurn();
    }
  }

  function emptyCells() {
    const taken = new Set(snake.map((p) => `${p.x},${p.y}`));
    if (food) taken.add(`${food.x},${food.y}`);
    if (bonus) taken.add(`${bonus.x},${bonus.y}`);
    const out = [];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (!taken.has(`${x},${y}`)) out.push({ x, y });
      }
    }
    return out;
  }

  function spawnFood() {
    const cells = emptyCells();
    if (cells.length === 0) {
      triggerGameOver(true);
      return;
    }
    food = cells[Math.floor(Math.random() * cells.length)];
  }

  function spawnBonus() {
    const cells = emptyCells();
    if (cells.length === 0) return;
    bonus = cells[Math.floor(Math.random() * cells.length)];
    bonusTicks = BONUS_MAX_TICKS;
  }

  function getStepMs() {
    const base = SPEEDS[speedIdx].ms;
    const ramp = Math.min(Math.floor(foodsEaten / 5), 6) * 4;
    return Math.max(44, base - ramp);
  }

  function spawnParticles(gx, gy, color, count = 14) {
    if (theme === "nokia") count = 6;
    const cx = gx * CELL + CELL / 2;
    const cy = gy * CELL + CELL / 2;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const spd = 70 + Math.random() * 145;
      particles.push({
        x: cx,
        y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        size: 2.5 + Math.random() * 3.5,
        life: 0.42 + Math.random() * 0.28,
        maxLife: 0.7,
        color,
      });
    }
  }

  function addPopup(gx, gy, text, color) {
    popups.push({
      x: gx * CELL + CELL / 2,
      y: gy * CELL + 4,
      text,
      color,
      life: 0.85,
      maxLife: 0.85,
    });
  }

  function stepGame() {
    prevSnake = snake.map((p) => ({ ...p }));

    if (dirQueue.length > 0) {
      direction = dirQueue.shift();
    }

    const head = snake[0];
    const vec = DIRS[direction];
    let nx = head.x + vec.x;
    let ny = head.y + vec.y;

    if (mode === "wrap") {
      nx = (nx + COLS) % COLS;
      ny = (ny + ROWS) % ROWS;
    } else if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) {
      triggerGameOver(false);
      return;
    }

    const ateFood = food && nx === food.x && ny === food.y;
    const ateBonus = bonus && nx === bonus.x && ny === bonus.y;

    // Self collision check (allow stepping onto tail tip when tail vacates)
    const checkLen = ateFood ? snake.length : snake.length - 1;
    for (let i = 0; i < checkLen; i++) {
      if (snake[i].x === nx && snake[i].y === ny) {
        triggerGameOver(false);
        return;
      }
    }

    snake.unshift({ x: nx, y: ny });

    if (ateFood) {
      const now = performance.now();
      combo = now - lastEatAt < 2800 ? Math.min(8, combo + 1) : 1;
      maxCombo = Math.max(maxCombo, combo);
      lastEatAt = now;

      foodsEaten++;
      const gained = SPEEDS[speedIdx].pts * combo;
      score += gained;
      if (score > (scoresDB.best[mode] || 0)) {
        scoresDB.best[mode] = score;
        newRecord = true;
      }
      audio.playEat(combo, theme === "nokia");
      spawnParticles(nx, ny, getVar("--food"), 14);
      addPopup(nx, ny, combo > 1 ? `+${gained} x${combo}` : `+${gained}`, getVar("--accent"));
      shakeMag = Math.min(4.5, 1.8 + combo * 0.35);

      spawnFood();
      if (foodsEaten % 5 === 0 && !bonus) {
        spawnBonus();
      }
    } else {
      snake.pop();
      prevSnake.length = Math.min(prevSnake.length, snake.length);
    }

    if (ateBonus) {
      const ratio = bonusTicks / BONUS_MAX_TICKS;
      const gained = Math.round(SPEEDS[speedIdx].pts * (3 + 5 * ratio));
      score += gained;
      audio.playBonus(theme === "nokia");
      spawnParticles(nx, ny, getVar("--bonus"), 22);
      addPopup(nx, ny, `★ +${gained}`, getVar("--gold"));
      shakeMag = 6;
      bonus = null;
      bonusTicks = 0;
    } else if (bonus) {
      bonusTicks--;
      if (bonusTicks <= 0) {
        bonus = null;
      }
    }

    updateHUD();
  }

  function triggerGameOver(won) {
    gameState = "gameover";
    lastGameOverAt = performance.now();
    stateChip.textContent = won ? "PERFECT" : "GAME OVER";
    audio.playGameOver(theme === "nokia");
    shakeMag = 10;
    if (snake[0]) {
      spawnParticles(snake[0].x, snake[0].y, getVar("--danger"), 26);
    }
    recordScore();
    finalScore.textContent = score;
    finalBest.textContent = scoresDB.best[mode] || score;
    finalCombo.textContent = `x${maxCombo}`;
    recordBadge.textContent = won
      ? "PERFECT BOARD"
      : newRecord
        ? "★ NEW HIGH SCORE ★"
        : "RUN COMPLETE";
    recordBadge.classList.toggle("danger", !newRecord && !won);
    renderLeaderboard();
    gameOverOverlay.classList.remove("hidden");
    updateHUD();
  }

  function updateHUD() {
    scoreVal.textContent = score;
    bestVal.textContent = scoresDB.best[mode] || 0;
    comboVal.textContent = `x${combo}`;
    lenVal.textContent = snake.length;
    modeLabel.textContent = mode.toUpperCase();
    speedLabel.textContent = SPEEDS[speedIdx].name;

    if (bonus && gameState === "playing") {
      bonusMeter.classList.add("active");
      bonusFill.style.width = `${Math.round((bonusTicks / BONUS_MAX_TICKS) * 100)}%`;
    } else {
      bonusMeter.classList.remove("active");
      bonusFill.style.width = "0%";
    }
  }

  // -------------------------------------------------------------------------
  // Rendering (Smooth Neon Modern & Crisp Classic Nokia Pixel)
  // -------------------------------------------------------------------------

  function render(now) {
    const dt = Math.min(0.05, (now - lastFrameAt) / 1000);
    lastFrameAt = now;
    pulseTime += dt;

    if (gameState === "playing") {
      tickAccum += dt * 1000;
      const stepMs = getStepMs();
      while (tickAccum >= stepMs) {
        tickAccum -= stepMs;
        stepGame();
        if (gameState !== "playing") break;
      }
      // Decay combo indicator if idle
      if (combo > 1 && now - lastEatAt > 2800) {
        combo = 1;
        updateHUD();
      }
    }

    // Update particles & popups
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }
    for (let i = popups.length - 1; i >= 0; i--) {
      const pop = popups[i];
      pop.y -= 36 * dt;
      pop.life -= dt;
      if (pop.life <= 0) popups.splice(i, 1);
    }
    shakeMag *= Math.pow(0.001, dt);

    const alpha =
      gameState === "playing" && theme !== "nokia"
        ? Math.min(1, tickAccum / Math.max(1, getStepMs()))
        : 1;

    drawScene(alpha);
    requestAnimationFrame(render);
  }

  function drawScene(interp) {
    const w = canvas.width;
    const h = canvas.height;
    const isNokia = theme === "nokia";

    const bg = getVar("--canvas-bg");
    const gridColor = getVar("--grid-line");
    const headCol = getVar("--snake-head");
    const bodyCol = getVar("--snake-body");
    const tailCol = getVar("--snake-tail");
    const foodCol = getVar("--food");
    const bonusCol = getVar("--bonus");

    ctx.save();
    if (shakeMag > 0.25) {
      ctx.translate(
        (Math.random() - 0.5) * shakeMag,
        (Math.random() - 0.5) * shakeMag
      );
    }

    // Background
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle grid
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += CELL) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = 0; y <= h; y += CELL) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Arena border (solid thick wall for Box mode, dashed subtle for Wrap mode)
    ctx.save();
    if (mode === "box") {
      ctx.strokeStyle = isNokia ? "#0f380f" : getVar("--danger");
      ctx.lineWidth = isNokia ? 6 : 4;
      ctx.shadowColor = isNokia ? "transparent" : getVar("--danger");
      ctx.shadowBlur = isNokia ? 0 : 12;
      ctx.strokeRect(2, 2, w - 4, h - 4);
    } else {
      ctx.strokeStyle = isNokia ? "rgba(15,56,15,0.45)" : getVar("--border-hi");
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.strokeRect(1, 1, w - 2, h - 2);
    }
    ctx.restore();

    // Draw Food
    if (food) {
      const fx = food.x * CELL + CELL / 2;
      const fy = food.y * CELL + CELL / 2;
      if (isNokia) {
        // Classic Nokia 4-dot pixel diamond
        const p = 6;
        ctx.fillStyle = foodCol;
        ctx.fillRect(food.x * CELL + p + 4, food.y * CELL + 3, p, p);
        ctx.fillRect(food.x * CELL + p + 4, food.y * CELL + CELL - p - 3, p, p);
        ctx.fillRect(food.x * CELL + 3, food.y * CELL + p + 4, p, p);
        ctx.fillRect(food.x * CELL + CELL - p - 3, food.y * CELL + p + 4, p, p);
      } else {
        const pulse = 1 + Math.sin(pulseTime * 6.5) * 0.14;
        ctx.save();
        ctx.shadowColor = foodCol;
        ctx.shadowBlur = 18;
        ctx.fillStyle = foodCol;
        ctx.beginPath();
        ctx.arc(fx, fy, 8.5 * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = "rgba(255,255,255,0.8)";
        ctx.beginPath();
        ctx.arc(fx - 2.6, fy - 2.8, 2.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Draw Bonus Orb / Nokia Pixel Bug
    if (bonus && gameState === "playing") {
      const bx = bonus.x * CELL + CELL / 2;
      const by = bonus.y * CELL + CELL / 2;
      const blink = bonusTicks > 8 || Math.floor(pulseTime * 10) % 2 === 0;
      if (blink) {
        if (isNokia) {
          ctx.fillStyle = bonusCol;
          ctx.fillRect(bonus.x * CELL + 5, bonus.y * CELL + 7, CELL - 10, CELL - 14);
          ctx.fillRect(bonus.x * CELL + 8, bonus.y * CELL + 4, CELL - 16, CELL - 8);
          ctx.fillStyle = bg;
          ctx.fillRect(bonus.x * CELL + 11, bonus.y * CELL + 11, 6, 6);
        } else {
          const ratio = bonusTicks / BONUS_MAX_TICKS;
          ctx.save();
          ctx.strokeStyle = bonusCol;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(bx, by, 13, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
          ctx.stroke();

          ctx.shadowColor = bonusCol;
          ctx.shadowBlur = 20;
          ctx.fillStyle = bonusCol;
          ctx.beginPath();
          ctx.arc(bx, by, 8.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // Draw Snake
    if (isNokia) {
      drawNokiaSnake(headCol, bodyCol, bg);
    } else {
      drawModernSnake(interp, headCol, bodyCol, tailCol);
    }

    // Particles
    for (const p of particles) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * a, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Floating score popups
    for (const pop of popups) {
      const a = Math.max(0, pop.life / pop.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = "900 14px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = pop.color;
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = 6;
      ctx.fillText(pop.text, pop.x, pop.y);
      ctx.restore();
    }

    ctx.restore();
  }

  function interpPos(curr, prev, alpha) {
    if (!prev) return curr;
    // Do not interpolate across wrap-around edges
    if (Math.abs(curr.x - prev.x) > 1.5 || Math.abs(curr.y - prev.y) > 1.5) {
      return curr;
    }
    return {
      x: prev.x + (curr.x - prev.x) * alpha,
      y: prev.y + (curr.y - prev.y) * alpha,
    };
  }

  function drawModernSnake(alpha, headCol, bodyCol, tailCol) {
    if (snake.length === 0) return;

    // Render from tail to head for clean overlapping rounded segments
    for (let i = snake.length - 1; i >= 0; i--) {
      const pos = interpPos(snake[i], prevSnake[i], alpha);
      const t = snake.length > 1 ? i / (snake.length - 1) : 0;
      const cx = pos.x * CELL + CELL / 2;
      const cy = pos.y * CELL + CELL / 2;
      const radius = i === 0 ? 12.2 : Math.max(7.2, 11.4 - t * 3.4);

      ctx.save();
      if (i === 0) {
        ctx.fillStyle = headCol;
        ctx.shadowColor = headCol;
        ctx.shadowBlur = 18;
      } else {
        ctx.fillStyle = t < 0.6 ? bodyCol : tailCol;
        ctx.shadowColor = bodyCol;
        ctx.shadowBlur = i < 4 ? 10 : 4;
      }

      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();

      // Bridge to previous segment so body flows smoothly
      if (i > 0) {
        const nextPos = interpPos(snake[i - 1], prevSnake[i - 1], alpha);
        if (Math.abs(nextPos.x - pos.x) <= 1.2 && Math.abs(nextPos.y - pos.y) <= 1.2) {
          ctx.lineWidth = radius * 1.9;
          ctx.lineCap = "round";
          ctx.strokeStyle = ctx.fillStyle;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(nextPos.x * CELL + CELL / 2, nextPos.y * CELL + CELL / 2);
          ctx.stroke();
        }
      }

      // Eyes on head
      if (i === 0) {
        ctx.shadowBlur = 0;
        const vec = DIRS[direction];
        const px = -vec.y;
        const py = vec.x;
        const e1x = cx + vec.x * 4.2 + px * 4.5;
        const e1y = cy + vec.y * 4.2 + py * 4.5;
        const e2x = cx + vec.x * 4.2 - px * 4.5;
        const e2y = cy + vec.y * 4.2 - py * 4.5;
        ctx.fillStyle = "#06111e";
        ctx.beginPath();
        ctx.arc(e1x, e1y, 2.7, 0, Math.PI * 2);
        ctx.arc(e2x, e2y, 2.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(e1x + vec.x * 0.8, e1y + vec.y * 0.8, 1.1, 0, Math.PI * 2);
        ctx.arc(e2x + vec.x * 0.8, e2y + vec.y * 0.8, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawNokiaSnake(headCol, bodyCol, bg) {
    const pad = 2;
    for (let i = 0; i < snake.length - 1; i++) {
      const a = snake[i];
      const b = snake[i + 1];
      if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) !== 1) continue;
      const left = Math.min(a.x, b.x) * CELL + pad;
      const top = Math.min(a.y, b.y) * CELL + pad;
      const right = Math.max(a.x, b.x) * CELL + CELL - pad;
      const bottom = Math.max(a.y, b.y) * CELL + CELL - pad;
      ctx.fillStyle = bodyCol;
      ctx.fillRect(left, top, right - left, bottom - top);
    }

    snake.forEach((seg, i) => {
      const p = i === snake.length - 1 && snake.length >= 3 ? 5 : pad;
      ctx.fillStyle = i === 0 ? headCol : bodyCol;
      ctx.fillRect(seg.x * CELL + p, seg.y * CELL + p, CELL - p * 2, CELL - p * 2);
      if (i === 0) {
        ctx.fillStyle = bg;
        const vec = DIRS[direction];
        const ex = seg.x * CELL + CELL / 2 + vec.x * 5;
        const ey = seg.y * CELL + CELL / 2 + vec.y * 5;
        ctx.fillRect(ex - vec.y * 5 - 2, ey + vec.x * 5 - 2, 4, 4);
        ctx.fillRect(ex + vec.y * 5 - 2, ey - vec.x * 5 - 2, 4, 4);
      } else if (i % 2 === 1 && i < snake.length - 1) {
        ctx.fillStyle = bg;
        ctx.fillRect(seg.x * CELL + CELL / 2 - 2, seg.y * CELL + CELL / 2 - 2, 4, 4);
      }
    });
  }

  // -------------------------------------------------------------------------
  // UI Events & Controls
  // -------------------------------------------------------------------------

  async function toggleCamera() {
    if (gesture.running) {
      gesture.stop();
      camToggleBtn.textContent = "ENABLE";
      camToggleBtn.classList.remove("active");
      camPlaceholder.classList.remove("hidden");
      gestureToast.textContent = "READY";
    } else {
      camPlaceholder.classList.add("hidden");
      const ok = await gesture.start();
      if (ok) {
        camToggleBtn.textContent = "STOP CAM";
        camToggleBtn.classList.add("active");
      } else {
        camPlaceholder.classList.remove("hidden");
      }
    }
  }

  document.getElementById("startBtn").addEventListener("click", startGame);
  document.getElementById("quickCamBtn").addEventListener("click", async () => {
    if (!gesture.running) await toggleCamera();
  });
  document.getElementById("resumeBtn").addEventListener("click", togglePause);
  document.getElementById("restartPauseBtn").addEventListener("click", startGame);
  document.getElementById("retryBtn").addEventListener("click", startGame);
  document.getElementById("menuBtn").addEventListener("click", returnToMenu);
  document.getElementById("pauseBtn").addEventListener("click", () => {
    if (gameState === "playing" || gameState === "paused") togglePause();
  });
  document.getElementById("restartBtn").addEventListener("click", startGame);

  document.querySelectorAll("#themeGroup .pill").forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.dataset.theme));
  });

  document.getElementById("modeBtn").addEventListener("click", () => {
    mode = mode === "wrap" ? "box" : "wrap";
    localStorage.setItem("gsnake_mode", mode);
    updateHUD();
    if (gameState === "playing") startGame();
  });

  document.getElementById("speedBtn").addEventListener("click", () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    localStorage.setItem("gsnake_speed", String(speedIdx));
    updateHUD();
  });

  document.getElementById("soundBtn").addEventListener("click", () => {
    audio.enabled = !audio.enabled;
    soundIcon.textContent = audio.enabled ? "🔊" : "🔇";
  });

  camToggleBtn.addEventListener("click", toggleCamera);

  document.querySelectorAll("#gestureModeGroup .seg").forEach((btn) => {
    btn.addEventListener("click", () => {
      gesture.gestureMode = btn.dataset.gmode;
      document.querySelectorAll("#gestureModeGroup .seg").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
    });
  });

  sensSlider.addEventListener("input", () => {
    const val = Number(sensSlider.value);
    gesture.sensitivity = val;
    sensVal.textContent = SENS_LABELS[val - 1];
  });

  // Trainer controls
  document.querySelectorAll("#trainLabelGrid .lbl-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTrainLabel = btn.dataset.label;
      document.querySelectorAll("#trainLabelGrid .lbl-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
    });
  });

  document.getElementById("captureBtn").addEventListener("click", async () => {
    if (!gesture.running) {
      await toggleCamera();
      if (!gesture.running) {
        trainerTip.textContent = "Enable webcam first to capture hand samples.";
        return;
      }
    }
    if (captureTimer) return;
    let remaining = 6;
    let captured = 0;
    trainerTip.innerHTML = `Capturing <b>${activeTrainLabel}</b>… hold or repeat gesture!`;
    captureTimer = setInterval(() => {
      if (gesture.captureSample(activeTrainLabel)) {
        captured++;
        audio.playCapture();
        updateModelUI();
      }
      remaining--;
      if (remaining <= 0) {
        clearInterval(captureTimer);
        captureTimer = null;
        trainerTip.innerHTML =
          captured > 0
            ? `Captured <b>${captured}</b> samples for <b>${activeTrainLabel}</b>. Capture another label, then click <b>Train &amp; Save</b>.`
            : `No hand/motion detected yet. Move closer to camera and retry.`;
      }
    }, 240);
  });

  document.getElementById("trainBtn").addEventListener("click", async () => {
    const res = await gesture.trainAndSave();
    if (!res.ok) {
      trainerTip.textContent = res.error;
      return;
    }
    audio.playTrained();
    updateModelUI();
    trainerTip.innerHTML = `Trained <b>k-NN AI</b> (${res.count} samples, <b>${res.accuracy}%</b> accuracy)${
      res.savedRemote ? " &amp; saved to disk!" : "!"
    }`;
  });

  document.getElementById("clearModelBtn").addEventListener("click", async () => {
    await gesture.clearModel();
    updateModelUI();
    trainerTip.textContent = "Cleared custom samples. Swipe mode remains active.";
  });

  // Keyboard bindings
  window.addEventListener("keydown", (e) => {
    const keyMap = {
      ArrowUp: "UP",
      w: "UP",
      W: "UP",
      ArrowDown: "DOWN",
      s: "DOWN",
      S: "DOWN",
      ArrowLeft: "LEFT",
      a: "LEFT",
      A: "LEFT",
      ArrowRight: "RIGHT",
      d: "RIGHT",
      D: "RIGHT",
    };

    if (keyMap[e.key]) {
      e.preventDefault();
      const dir = keyMap[e.key];
      highlightDirection(dir);
      lastInputChip.textContent = `INPUT: KEY ${dir}`;
      if (gameState === "menu") {
        startGame();
        queueDirection(dir);
      } else if (gameState === "playing") {
        queueDirection(dir);
      }
      return;
    }

    if (e.key === " " || e.key === "p" || e.key === "P") {
      e.preventDefault();
      if (gameState === "menu" || gameState === "gameover") startGame();
      else togglePause();
    } else if (e.key === "Enter") {
      if (gameState === "menu" || gameState === "gameover") startGame();
      else if (gameState === "paused") togglePause();
    } else if (e.key === "r" || e.key === "R") {
      startGame();
    } else if (e.key === "g" || e.key === "G") {
      toggleCamera();
    } else if (e.key === "m" || e.key === "M") {
      audio.enabled = !audio.enabled;
      soundIcon.textContent = audio.enabled ? "🔊" : "🔇";
    } else if (e.key === "t" || e.key === "T") {
      const order = ["neon", "nokia", "ember", "frost"];
      applyTheme(order[(order.indexOf(theme) + 1) % order.length]);
    } else if (e.key === "Escape" && gameState !== "menu") {
      returnToMenu();
    }
  });

  // Boot
  applyTheme(theme);
  initDemoSnake();
  loadScores();
  setTimeout(updateModelUI, 350);
  requestAnimationFrame(render);
})();
