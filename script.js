// ==========================================
// 1. STATE & AHMEDABAD DEFAULTS
// ==========================================
const GRID_SIZE = 50;
const DT = 0.1;

const DEFAULT_PARAMS = {
  ambientTemp: 45.0,
  bldgHeat: 10.0,
  roadHeat: 15.0,
  treeRoadHeat: 4.0,
  treeCooling: 13.0,
  parkCooling: 7.0,
  windX: 1.3,   // Positive = West to East
  windY: 0.5,   // Positive = South to North
  alpha: 0.15,
  iterations: 200
};

let params = { ...DEFAULT_PARAMS };
let cityMap = new Uint8Array(GRID_SIZE * GRID_SIZE);
let thermalHistory = [];
let treeLocations = [];

let currentTool = 1;
let brushRadius = 1;
let isDrawing = false;
let isSimulated = false;
let isPlaying = false;
let playTimer = null;

const idx = (x, y) => y * GRID_SIZE + x;
const $ = (id) => document.getElementById(id);

// Canvas
const canvas = $("simCanvas");
const ctx = canvas.getContext("2d");

// ==========================================
// 2. PAKWAN JUNCTION TOPOLOGY GENERATOR
// ==========================================
function createPakwanGrid() {
  // Default base: Dense commercial buildings (1)
  const map = new Uint8Array(GRID_SIZE * GRID_SIZE).fill(1);
  const fillRect = (x1, x2, y1, y2, val) => {
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        map[idx(x, y)] = val;
      }
    }
  };

  // --- MAIN INTERSECTION (Defines the 4 Quadrants) ---
  fillRect(22, 28, 0, 50, 3);  // Main N-S Highway
  fillRect(0, 50, 22, 28, 3);  // Main E-W Crossroad

  // Thin plantable soil medians along the main roads
  fillRect(24, 26, 1, 21, 0);
  fillRect(24, 26, 29, 49, 0);
  fillRect(1, 21, 24, 26, 0);
  fillRect(29, 49, 24, 26, 0);

  // --- 1. TOP-LEFT QUADRANT: Municipal Park ---
  fillRect(1, 21, 1, 21, 4);   // Existing Park (Dark Green)

  // --- 2. TOP-RIGHT QUADRANT: Sand/Soil + Road-Edge Trees ---
  fillRect(28, 49, 1, 22, 0);  // Open Sand / Plantable Soil (Khaki)
  fillRect(28, 30, 1, 22, 4);  // Tree outline along N-S highway
  fillRect(28, 49, 20, 22, 4); // Tree outline along E-W crossroad

  // --- 3. BOTTOM-RIGHT QUADRANT: Mixed Buildings, Tree-Lined Roads, Pocket Garden & In-Between Trees ---
  fillRect(28, 49, 28, 49, 0); // Base soil between structures
  // Internal interconnecting tree-lined roads (5)
  fillRect(28, 49, 38, 40, 5); // Horizontal internal tree-lined road
  fillRect(38, 40, 28, 49, 5); // Vertical internal tree-lined road
  // Mixed buildings
  fillRect(30, 36, 30, 36, 1); // Building Block 1
  fillRect(42, 48, 30, 36, 1); // Building Block 2
  fillRect(30, 36, 42, 48, 1); // Building Block 3
  // Very small garden patch
  fillRect(42, 46, 42, 46, 4);
  // Pre-existing trees planted in between buildings
  fillRect(36, 38, 31, 35, 4);
  fillRect(31, 35, 36, 38, 4);
  fillRect(43, 47, 36, 38, 4);
  fillRect(36, 38, 43, 47, 4);

  // --- 4. BOTTOM-LEFT QUADRANT: Dense Commercial Contrast ---
  fillRect(14, 16, 28, 49, 3); // Service road
  fillRect(17, 19, 29, 48, 0); // Restricted soil setback strip

  return map;
}

// ==========================================
// 3. PHYSICS ENGINE (ADVECTION-DIFFUSION)
// ==========================================
function runThermalSimulation(map, p) {
  let T = new Float64Array(GRID_SIZE * GRID_SIZE).fill(p.ambientTemp);
  let T_new = new Float64Array(GRID_SIZE * GRID_SIZE);
  const canvasWindY = -p.windY; // Canvas Y=0 is top (North)

  for (let iter = 0; iter < p.iterations; iter++) {
    T_new.set(T);
    for (let y = 1; y < GRID_SIZE - 1; y++) {
      for (let x = 1; x < GRID_SIZE - 1; x++) {
        const i = idx(x, y);
        const cell = map[i];

        if (cell === 1) { T_new[i] = p.ambientTemp + p.bldgHeat; continue; }
        if (cell === 3) { T_new[i] = p.ambientTemp + p.roadHeat; continue; }
        if (cell === 5) { T_new[i] = p.ambientTemp + p.treeRoadHeat; continue; }
        if (cell === 4) { T_new[i] = p.ambientTemp - p.parkCooling; continue; }
        if (cell === 2) { T_new[i] = p.ambientTemp - p.treeCooling; continue; }

        const advX = p.windX > 0
          ? p.windX * (T[i] - T[idx(x - 1, y)])
          : p.windX * (T[idx(x + 1, y)] - T[i]);

        const advY = canvasWindY > 0
          ? canvasWindY * (T[i] - T[idx(x, y - 1)])
          : canvasWindY * (T[idx(x, y + 1)] - T[i]);

        const diff = p.alpha * (T[idx(x + 1, y)] + T[idx(x - 1, y)] + T[idx(x, y + 1)] + T[idx(x, y - 1)] - 4 * T[i]);
        let val = T[i] + DT * (-advX - advY + diff);
        T_new[i] = val < 0 ? 0 : (val > 80 ? 80 : val);
      }
    }
    T.set(T_new);
  }
  return T;
}

function jetColor(temp, minT, maxT) {
  const span = Math.max(1, maxT - minT);
  const t = Math.max(0, Math.min(1, (temp - minT) / span));
  const r = Math.max(0, Math.min(255, Math.floor(255 * Math.min(4 * t - 1.5, -4 * t + 4.5))));
  const g = Math.max(0, Math.min(255, Math.floor(255 * Math.min(4 * t - 0.5, -4 * t + 3.5))));
  const b = Math.max(0, Math.min(255, Math.floor(255 * Math.min(4 * t + 0.5, -4 * t + 2.5))));
  return [r, g, b];
}

// ==========================================
// 4. RENDERING FUNCTIONS
// ==========================================
function renderDesignCanvas() {
  const cellPx = canvas.width / GRID_SIZE;
  const palette = { 0: "#e9d8a6", 1: "#64748b", 2: "#4ade80", 3: "#0f172a", 4: "#15803d", 5: "#4d7c0f" };

  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      ctx.fillStyle = palette[cityMap[idx(x, y)]];
      ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx);
    }
  }
}

function renderSimCanvas(treeCount) {
  if (!thermalHistory.length) return;

  const cellPx = canvas.width / GRID_SIZE;
  const T = thermalHistory[treeCount];
  const overlayOn = $("overlaySwitch").checked;
  const minLegend = Math.round(params.ambientTemp - params.treeCooling);
  const maxLegend = Math.round(params.ambientTemp + params.roadHeat);

  let peak = -Infinity;
  let sum = 0;

  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      const i = idx(x, y);
      const temp = T[i];
      if (temp > peak) peak = temp;
      sum += temp;

      const [r, g, b] = jetColor(temp, minLegend, maxLegend);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx);

      if (overlayOn) {
        const cell = cityMap[i];
        if (cell === 1) { ctx.fillStyle = "rgba(15, 23, 42, 0.52)"; ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx); }
        else if (cell === 3) { ctx.fillStyle = "rgba(0, 0, 0, 0.68)"; ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx); }
        else if (cell === 4) { ctx.fillStyle = "rgba(21, 128, 61, 0.9)"; ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx); }
        else if (cell === 5) { ctx.fillStyle = "rgba(77, 124, 15, 0.82)"; ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx); }
      }
    }
  }

  // Draw AI-Placed Trees (Bright Mint Green)
  ctx.fillStyle = "#4ade80";
  ctx.strokeStyle = "#064e3b";
  ctx.lineWidth = 1;
  for (let k = 0; k < treeCount; k++) {
    const { x, y } = treeLocations[k];
    ctx.fillRect((x - 0.25) * cellPx, (y - 0.25) * cellPx, cellPx * 1.5, cellPx * 1.5);
    ctx.strokeRect((x - 0.25) * cellPx, (y - 0.25) * cellPx, cellPx * 1.5, cellPx * 1.5);
  }

  const avg = sum / T.length;
  const baseAvg = thermalHistory[0].reduce((a, b) => a + b, 0) / T.length;

  $("deployedLabel").textContent = `${treeCount} / ${treeLocations.length}`;
  $("metricPeak").textContent = `${peak.toFixed(1)}°C`;
  $("metricAvg").textContent = `${avg.toFixed(1)}°C`;
  $("metricDelta").textContent = `${(avg - baseAvg).toFixed(2)}°C`;
}

// ==========================================
// 5. UI SYNCHRONIZATION & PLAYBACK
// ==========================================
function syncUIWithParams() {
  const minLegend = Math.round(params.ambientTemp - params.treeCooling);
  const maxLegend = Math.round(params.ambientTemp + params.roadHeat);

  // Tool chip temps
  $("toolTemp1").textContent = `${(params.ambientTemp + params.bldgHeat).toFixed(0)}°C`;
  $("toolTemp3").textContent = `${(params.ambientTemp + params.roadHeat).toFixed(0)}°C`;
  $("toolTemp5").textContent = `${(params.ambientTemp + params.treeRoadHeat).toFixed(0)}°C`;
  $("toolTemp4").textContent = `${(params.ambientTemp - params.parkCooling).toFixed(0)}°C`;
  $("toolTemp0").textContent = `${params.ambientTemp.toFixed(0)}°C`;

  // Top telemetry ribbon & legend
  $("ribAmbient").textContent = `Ambient: ${params.ambientTemp}°C`;
  $("ribAsphalt").textContent = `Asphalt: ${(params.ambientTemp + params.roadHeat).toFixed(0)}°C`;
  $("ribWind").textContent = `Wind: (${params.windX}, ${params.windY}) m/s`;
  $("ribAlpha").textContent = `α: ${params.alpha}`;
  $("legMin").textContent = `${minLegend}°C (Cool Canopy)`;
  $("legMid").textContent = `${params.ambientTemp.toFixed(0)}°C (Ambient)`;
  $("legMax").textContent = `${maxLegend}°C (Bare Asphalt)`;

  // Params Lab labels & sliders
  $("pWindX").value = params.windX;
  $("valWindX").textContent = `${params.windX} m/s`;
  $("pWindY").value = params.windY;
  $("valWindY").textContent = `${params.windY} m/s`;
  $("pAlpha").value = params.alpha;
  $("valAlpha").textContent = `${params.alpha}`;
  $("pIter").value = params.iterations;
  $("valIter").textContent = `${params.iterations}`;
  $("pAmbient").value = params.ambientTemp;
  $("valAmbient").textContent = `${params.ambientTemp}°C`;
  $("pRoadHeat").value = params.roadHeat;
  $("valRoadHeat").textContent = `+${params.roadHeat}°C (${(params.ambientTemp + params.roadHeat).toFixed(1)}°C)`;
  $("pBldgHeat").value = params.bldgHeat;
  $("valBldgHeat").textContent = `+${params.bldgHeat}°C (${(params.ambientTemp + params.bldgHeat).toFixed(1)}°C)`;
  $("pTreeCool").value = params.treeCooling;
  $("valTreeCool").textContent = `-${params.treeCooling}°C (${(params.ambientTemp - params.treeCooling).toFixed(1)}°C)`;
  $("pParkCool").value = params.parkCooling;
  $("valParkCool").textContent = `-${params.parkCooling}°C (${(params.ambientTemp - params.parkCooling).toFixed(1)}°C)`;

  // Wind compass SVG
  const windMag = Math.hypot(params.windX, params.windY);
  const windAngleDeg = Math.atan2(-params.windY, params.windX) * (180 / Math.PI);
  $("windMagLabel").textContent = `${windMag.toFixed(2)} m/s`;
  $("windVecLabel").textContent = `Vector: (${params.windX} E, ${params.windY} N)`;
  const arrow = $("windArrowGroup");
  if (windMag > 0.05) {
    arrow.style.display = "inline";
    arrow.setAttribute("transform", `rotate(${windAngleDeg}, 40, 40)`);
  } else {
    arrow.style.display = "none";
  }

  // CFL Stability Badge
  const cfl = DT * (Math.abs(params.windX) + Math.abs(params.windY) + 4 * params.alpha);
  const badge = $("cflBadge");
  badge.textContent = `CFL: ${cfl.toFixed(2)} ${cfl < 0.85 ? "(Stable)" : "(Near Limit)"}`;
  badge.className = `badge ${cfl < 0.85 ? "text-bg-success" : "text-bg-warning"} mono`;
}

function stopPlayback() {
  isPlaying = false;
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = null;
  }
  $("playPauseBtn").textContent = "Play";
}

function exitSimulation() {
  stopPlayback();
  isSimulated = false;
  thermalHistory = [];
  treeLocations = [];
  $("treeSlider").disabled = true;
  $("treeSlider").max = 0;
  $("treeSlider").value = 0;
  $("playPauseBtn").disabled = true;
  $("deployedLabel").textContent = "0 / 0";
  $("metricPeak").textContent = "--°C";
  $("metricAvg").textContent = "--°C";
  $("metricDelta").textContent = "0.00°C";
}

function switchTab(tabName) {
  if (tabName === "sim") {
    $("tabSim").classList.remove("d-none");
    $("tabParams").classList.add("d-none");
    $("tabSimBtn").classList.add("active");
    $("tabParamsBtn").classList.remove("active");
    if (isSimulated) renderSimCanvas(parseInt($("treeSlider").value, 10));
    else renderDesignCanvas();
  } else {
    stopPlayback();
    $("tabSim").classList.add("d-none");
    $("tabParams").classList.remove("d-none");
    $("tabSimBtn").classList.remove("active");
    $("tabParamsBtn").classList.add("active");
  }
}

// ==========================================
// 6. AI OPTIMIZER (INTERIOR-CELL SAFE)
// ==========================================
function runAiOptimization() {
  switchTab("sim");
  stopPlayback();
  const btn = $("runAiBtn");
  btn.disabled = true;
  btn.textContent = "Computing Fluid Matrix...";

  setTimeout(() => {
    const budget = Math.max(1, Math.min(100, parseInt($("maxTreesInput").value, 10) || 20));
    const simCity = new Uint8Array(cityMap);
    thermalHistory = [];
    treeLocations = [];

    let currentT = runThermalSimulation(simCity, params);
    thermalHistory.push(new Float64Array(currentT));

    for (let n = 0; n < budget; n++) {
      let bestIdx = -1;
      let maxHeat = -Infinity;

      // Scan interior cells only (1 to GRID_SIZE - 2) so border trees are never wasted
      for (let y = 1; y < GRID_SIZE - 1; y++) {
        for (let x = 1; x < GRID_SIZE - 1; x++) {
          const i = idx(x, y);
          if (simCity[i] === 0 && currentT[i] > maxHeat) {
            maxHeat = currentT[i];
            bestIdx = i;
          }
        }
      }

      if (bestIdx === -1) break;
      simCity[bestIdx] = 2;
      treeLocations.push({ x: bestIdx % GRID_SIZE, y: Math.floor(bestIdx / GRID_SIZE) });

      currentT = runThermalSimulation(simCity, params);
      thermalHistory.push(new Float64Array(currentT));
    }

    const total = treeLocations.length;
    isSimulated = true;
    $("treeSlider").disabled = false;
    $("treeSlider").max = total;
    $("treeSlider").value = total;
    $("playPauseBtn").disabled = total === 0;

    btn.disabled = false;
    btn.textContent = "Run AI Thermodynamic Search";
    renderSimCanvas(total);
  }, 25);
}

// ==========================================
// 7. EVENT LISTENERS
// ==========================================
function paintAt(clientX, clientY) {
  if (isSimulated) exitSimulation();
  const rect = canvas.getBoundingClientRect();
  const gx = Math.floor(((clientX - rect.left) / rect.width) * GRID_SIZE);
  const gy = Math.floor(((clientY - rect.top) / rect.height) * GRID_SIZE);

  for (let dy = -brushRadius; dy <= brushRadius; dy++) {
    for (let dx = -brushRadius; dx <= brushRadius; dx++) {
      const nx = gx + dx;
      const ny = gy + dy;
      if (nx >= 0 && nx < GRID_SIZE && ny >= 0 && ny < GRID_SIZE) {
        cityMap[idx(nx, ny)] = currentTool;
      }
    }
  }
  renderDesignCanvas();
}

// Canvas Pointer Events (Mouse + Mobile Touch)
canvas.addEventListener("pointerdown", (e) => { isDrawing = true; paintAt(e.clientX, e.clientY); });
canvas.addEventListener("pointermove", (e) => { if (isDrawing) paintAt(e.clientX, e.clientY); });
window.addEventListener("pointerup", () => { isDrawing = false; });

// Tab Navigation
$("tabSimBtn").addEventListener("click", () => switchTab("sim"));
$("tabParamsBtn").addEventListener("click", () => switchTab("params"));

// Tool Selection
document.querySelectorAll(".tool-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tool-chip").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentTool = parseInt(btn.dataset.tool, 10);
  });
});

// Brush Size
$("brushSizeInput").addEventListener("input", (e) => {
  brushRadius = parseInt(e.target.value, 10);
  const size = brushRadius * 2 + 1;
  $("brushSizeLabel").textContent = `${size}×${size}`;
});

// Map Reset / Clear
$("resetPakwanBtn").addEventListener("click", () => {
  cityMap = createPakwanGrid();
  exitSimulation();
  renderDesignCanvas();
});

$("clearSoilBtn").addEventListener("click", () => {
  cityMap.fill(0);
  exitSimulation();
  renderDesignCanvas();
});

// AI Run & Playback
$("runAiBtn").addEventListener("click", runAiOptimization);
$("applyParamsBtn").addEventListener("click", runAiOptimization);

$("treeSlider").addEventListener("input", (e) => {
  stopPlayback();
  if (isSimulated) renderSimCanvas(parseInt(e.target.value, 10));
});

$("overlaySwitch").addEventListener("change", () => {
  if (isSimulated) renderSimCanvas(parseInt($("treeSlider").value, 10));
});

$("playPauseBtn").addEventListener("click", () => {
  if (!isSimulated || treeLocations.length === 0) return;
  if (isPlaying) {
    stopPlayback();
    return;
  }

  let currentVal = parseInt($("treeSlider").value, 10);
  if (currentVal >= treeLocations.length) {
    currentVal = 0;
    $("treeSlider").value = 0;
    renderSimCanvas(0);
  }

  isPlaying = true;
  $("playPauseBtn").textContent = "Pause";
  playTimer = setInterval(() => {
    currentVal += 1;
    $("treeSlider").value = currentVal;
    renderSimCanvas(currentVal);
    if (currentVal >= treeLocations.length) {
      stopPlayback();
    }
  }, 160);
});

// Parameter Sliders Binding
const paramBindings = [
  ["pWindX", "windX"],
  ["pWindY", "windY"],
  ["pAlpha", "alpha"],
  ["pIter", "iterations"],
  ["pAmbient", "ambientTemp"],
  ["pRoadHeat", "roadHeat"],
  ["pBldgHeat", "bldgHeat"],
  ["pTreeCool", "treeCooling"],
  ["pParkCool", "parkCooling"]
];

paramBindings.forEach(([inputId, paramKey]) => {
  $(inputId).addEventListener("input", (e) => {
    params[paramKey] = parseFloat(e.target.value);
    if (isSimulated) exitSimulation();
    syncUIWithParams();
  });
});

$("resetParamsBtn").addEventListener("click", () => {
  params = { ...DEFAULT_PARAMS };
  if (isSimulated) exitSimulation();
  syncUIWithParams();
});

// ==========================================
// 8. INITIALIZE ON LOAD
// ==========================================
cityMap = createPakwanGrid();
syncUIWithParams();
renderDesignCanvas();