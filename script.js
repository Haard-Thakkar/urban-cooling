// ==========================================
// 1. STATE, SPECIES DATABASE & DEFAULTS
// ==========================================
const GRID_SIZE = 50;
const CELL_METERS = 5; // Each cell = 5m x 5m
const DT = 0.1;

const DEFAULT_PARAMS = {
  ambientTemp: 45.0,
  bldgHeat: 10.0,
  roadHeat: 15.0,
  treeRoadHeat: 4.0,
  treeCooling: 13.0, // Reference Neem cooling
  parkCooling: 7.0,
  windX: 1.3,   // Positive = West to East
  windY: 0.5,   // Positive = South to North
  alpha: 0.15,
  iterations: 200
};

// Species calibrated to root space & canopy geometry
const SPECIES_DB = {
  ashoka: {
    key: "ashoka",
    name: "False Ashoka (Polyalthia)",
    shortName: "False Ashoka",
    color: "#2dd4bf",
    coolRatio: 8.0 / 13.0, // -8.0°C
    rootSpec: "Compact roots (<=5m clearance)",
    overrideNote: "Manual Override: Uniform False Ashoka selected (compact columnar profile, fits narrow medians without curb clearing)."
  },
  neem: {
    key: "neem",
    name: "Neem / Karanj (Azadirachta)",
    shortName: "Neem / Karanj",
    color: "#4ade80",
    coolRatio: 1.0, // -13.0°C
    rootSpec: "Deep taproot (10–15m clearance)",
    overrideNote: "Manual Override: Uniform Neem / Karanj selected (assumes +5m curb clearance around tight medians for deep taproot growth)."
  },
  peepal: {
    key: "peepal",
    name: "Peepal / Banyan (Ficus)",
    shortName: "Peepal / Banyan",
    color: "#a3e635",
    coolRatio: 15.5 / 13.0, // -15.5°C
    rootSpec: "Wide lateral roots (>=20m open soil)",
    overrideNote: "Manual Override: Uniform Peepal / Banyan selected (assumes +5–10m hardscape clearance around all tree pits to prevent root buckling)."
  }
};

let params = { ...DEFAULT_PARAMS };
let cityMap = new Uint8Array(GRID_SIZE * GRID_SIZE);
let thermalHistory = [];
let treeLocations = []; // Array of { x, y, recommendedKey }
let speciesOverride = "auto"; // "auto" | "ashoka" | "neem" | "peepal"

let currentTool = 1;
let brushRadius = 1;
let isDrawing = false;
let isSimulated = false;
let isPlaying = false;
let playTimer = null;

const idx = (x, y) => y * GRID_SIZE + x;
const $ = (id) => document.getElementById(id);

const canvas = $("simCanvas");
const ctx = canvas.getContext("2d");

// ==========================================
// 2. PAKWAN / CARDBOARD PROTOTYPE LAYOUT
// ==========================================
function createPakwanGrid() {
  const map = new Uint8Array(GRID_SIZE * GRID_SIZE).fill(1);
  const fillRect = (x1, x2, y1, y2, val) => {
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        map[idx(x, y)] = val;
      }
    }
  };

  // Main Intersection (4 Quadrants)
  fillRect(22, 28, 0, 50, 3);  // Main N-S Highway
  fillRect(0, 50, 22, 28, 3);  // Main E-W Crossroad

  // Thin plantable soil medians along main roads
  fillRect(24, 26, 1, 21, 0);
  fillRect(24, 26, 29, 49, 0);
  fillRect(1, 21, 24, 26, 0);
  fillRect(29, 49, 24, 26, 0);

  // 1. Top-Left Quadrant: Municipal Park
  fillRect(1, 21, 1, 21, 4);

  // 2. Top-Right Quadrant: Open Sand/Soil + Road-Edge Trees
  fillRect(28, 49, 1, 22, 0);
  fillRect(28, 30, 1, 22, 4);
  fillRect(28, 49, 20, 22, 4);

  // 3. Bottom-Right Quadrant: Mixed Buildings, Interconnecting Tree-Lined Roads & Pocket Garden
  fillRect(28, 49, 28, 49, 0);
  fillRect(28, 49, 38, 40, 5); // Horizontal tree-lined road
  fillRect(38, 40, 28, 49, 5); // Vertical tree-lined road
  fillRect(30, 36, 30, 36, 1);
  fillRect(42, 48, 30, 36, 1);
  fillRect(30, 36, 42, 48, 1);
  fillRect(42, 46, 42, 46, 4); // Pocket garden
  fillRect(36, 38, 31, 35, 4); // Pre-existing trees between buildings
  fillRect(31, 35, 36, 38, 4);
  fillRect(43, 47, 36, 38, 4);
  fillRect(36, 38, 43, 47, 4);

  // 4. Bottom-Left Quadrant: Dense Commercial + Narrow Service Setback
  fillRect(14, 16, 28, 49, 3);
  fillRect(17, 19, 29, 48, 0);

  return map;
}

// ==========================================
// 3. SPATIAL ROOT-CLEARANCE CLASSIFIER
// ==========================================
function classifyTreeSite(map, x, y) {
  let minHardDist = Infinity;

  // Scan 4-cell radius (20m) for buildings (1) or bare asphalt (3)
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= GRID_SIZE || ny < 0 || ny >= GRID_SIZE) continue;
      const cell = map[idx(nx, ny)];
      if (cell === 1 || cell === 3) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        if (dist < minHardDist) minHardDist = dist;
      }
    }
  }

  // Check if squeezed inside a narrow corridor (hardscape on opposite sides within 10m)
  const isHard = (cx, cy) => {
    if (cx < 0 || cx >= GRID_SIZE || cy < 0 || cy >= GRID_SIZE) return true;
    const c = map[idx(cx, cy)];
    return c === 1 || c === 3;
  };
  const pinchedEW = (isHard(x - 1, y) || isHard(x - 2, y)) && (isHard(x + 1, y) || isHard(x + 2, y));
  const pinchedNS = (isHard(x, y - 1) || isHard(x, y - 2)) && (isHard(x, y + 1) || isHard(x, y + 2));

  if (minHardDist <= 1 || pinchedEW || pinchedNS) {
    return "ashoka"; // Narrow median / tight setback (<=5m clearance)
  }
  if (minHardDist >= 4) {
    return "peepal"; // Wide open soil (>=20m root spread clearance)
  }
  return "neem"; // Moderate soil buffer (10-15m clearance)
}

function getEffectiveCooling(speciesKey) {
  return params.treeCooling * SPECIES_DB[speciesKey].coolRatio;
}

function getActiveSpeciesKey(tree) {
  return speciesOverride === "auto" ? tree.recommendedKey : speciesOverride;
}

// ==========================================
// 4. PHYSICS ENGINE (ADVECTION-DIFFUSION)
// ==========================================
function runThermalSimulation(map, coolingGrid, p) {
  let T = new Float64Array(GRID_SIZE * GRID_SIZE).fill(p.ambientTemp);
  let T_new = new Float64Array(GRID_SIZE * GRID_SIZE);
  const canvasWindY = -p.windY;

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
        if (cell === 2) { T_new[i] = p.ambientTemp - coolingGrid[i]; continue; }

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
// 5. RENDERING FUNCTIONS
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
  const minLegend = Math.round(params.ambientTemp - params.treeCooling * SPECIES_DB.peepal.coolRatio);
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

  // Draw AI-Placed Trees color-coded by active species (recommended or manual override)
  const counts = { ashoka: 0, neem: 0, peepal: 0 };
  ctx.strokeStyle = "#064e3b";
  ctx.lineWidth = 1;

  for (let k = 0; k < treeCount; k++) {
    const tree = treeLocations[k];
    const activeKey = getActiveSpeciesKey(tree);
    counts[activeKey] += 1;
    ctx.fillStyle = SPECIES_DB[activeKey].color;
    ctx.fillRect((tree.x - 0.25) * cellPx, (tree.y - 0.25) * cellPx, cellPx * 1.5, cellPx * 1.5);
    ctx.strokeRect((tree.x - 0.25) * cellPx, (tree.y - 0.25) * cellPx, cellPx * 1.5, cellPx * 1.5);
  }

  $("countAshoka").textContent = counts.ashoka;
  $("countNeem").textContent = counts.neem;
  $("countPeepal").textContent = counts.peepal;

  const avg = sum / T.length;
  const baseAvg = thermalHistory[0].reduce((a, b) => a + b, 0) / T.length;

  $("deployedLabel").textContent = `${treeCount} / ${treeLocations.length}`;
  $("metricPeak").textContent = `${peak.toFixed(1)}°C`;
  $("metricAvg").textContent = `${avg.toFixed(1)}°C`;
  $("metricDelta").textContent = `${(avg - baseAvg).toFixed(2)}°C`;
}

// ==========================================
// 6. UI SYNCHRONIZATION & CELL INSPECTOR
// ==========================================
function syncSpeciesOverrideUI() {
  const autoBtn = $("autoSpeciesBtn");
  const helper = $("speciesHelperText");
  const cards = document.querySelectorAll("#speciesCards .species-card");

  autoBtn.disabled = !isSimulated;
  autoBtn.classList.toggle("active", speciesOverride === "auto");

  cards.forEach((card) => {
    const spKey = card.dataset.species;
    card.classList.toggle("selectable", isSimulated);
    card.classList.toggle("active", isSimulated && speciesOverride === spKey);
  });

  if (!isSimulated) {
    helper.textContent = "Run AI search to view root-constrained recommendations, or click a species below to test clearing +5–10m surrounding space for uniform planting.";
    helper.className = "text-secondary mb-2";
  } else if (speciesOverride === "auto") {
    helper.textContent = "Showing automatic root-constrained recommendations. Click any species card below to override all trees & simulate +5–10m clearance.";
    helper.className = "text-secondary mb-2";
  } else {
    helper.textContent = SPECIES_DB[speciesOverride].overrideNote;
    helper.className = "text-success fw-medium mb-2";
  }
}

function syncUIWithParams() {
  const minLegend = Math.round(params.ambientTemp - params.treeCooling * SPECIES_DB.peepal.coolRatio);
  const maxLegend = Math.round(params.ambientTemp + params.roadHeat);

  $("toolTemp1").textContent = `${(params.ambientTemp + params.bldgHeat).toFixed(0)}°C`;
  $("toolTemp3").textContent = `${(params.ambientTemp + params.roadHeat).toFixed(0)}°C`;
  $("toolTemp5").textContent = `${(params.ambientTemp + params.treeRoadHeat).toFixed(0)}°C`;
  $("toolTemp4").textContent = `${(params.ambientTemp - params.parkCooling).toFixed(0)}°C`;
  $("toolTemp0").textContent = `${params.ambientTemp.toFixed(0)}°C`;

  $("ribAmbient").textContent = `Ambient: ${params.ambientTemp}°C`;
  $("ribAsphalt").textContent = `Asphalt: ${(params.ambientTemp + params.roadHeat).toFixed(0)}°C`;
  $("ribWind").textContent = `Wind: (${params.windX}, ${params.windY}) m/s`;
  $("ribAlpha").textContent = `α: ${params.alpha}`;

  $("legMin").textContent = `${minLegend}°C (Peepal Canopy)`;
  $("legMid").textContent = `${params.ambientTemp.toFixed(0)}°C (Ambient)`;
  $("legMax").textContent = `${maxLegend}°C (Bare Asphalt)`;

  // Update Species Card dynamic cooling values
  $("coolAshoka").textContent = `-${getEffectiveCooling("ashoka").toFixed(1)}°C`;
  $("coolNeem").textContent = `-${getEffectiveCooling("neem").toFixed(1)}°C`;
  $("coolPeepal").textContent = `-${getEffectiveCooling("peepal").toFixed(1)}°C`;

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

  const cfl = DT * (Math.abs(params.windX) + Math.abs(params.windY) + 4 * params.alpha);
  const badge = $("cflBadge");
  badge.textContent = `CFL: ${cfl.toFixed(2)} ${cfl < 0.85 ? "(Stable)" : "(Near Limit)"}`;
  badge.className = `badge ${cfl < 0.85 ? "text-bg-success" : "text-bg-warning"} mono`;
}

function inspectCell(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const gx = Math.floor(((clientX - rect.left) / rect.width) * GRID_SIZE);
  const gy = Math.floor(((clientY - rect.top) / rect.height) * GRID_SIZE);
  if (gx < 0 || gx >= GRID_SIZE || gy < 0 || gy >= GRID_SIZE) return;

  const cell = cityMap[idx(gx, gy)];
  const currentStep = parseInt($("treeSlider").value, 10);
  const deployedTree = isSimulated
    ? treeLocations.slice(0, currentStep).find((t) => t.x === gx && t.y === gy)
    : null;

  const baseTemps = {
    0: params.ambientTemp,
    1: params.ambientTemp + params.bldgHeat,
    3: params.ambientTemp + params.roadHeat,
    4: params.ambientTemp - params.parkCooling,
    5: params.ambientTemp + params.treeRoadHeat
  };

  const cellTemp = isSimulated && thermalHistory[currentStep]
    ? thermalHistory[currentStep][idx(gx, gy)]
    : (baseTemps[cell] ?? params.ambientTemp);

  const tempStr = ` • Temp: ${cellTemp.toFixed(1)}°C`;

  if (deployedTree) {
    const activeKey = getActiveSpeciesKey(deployedTree);
    const sp = SPECIES_DB[activeKey];
    if (speciesOverride === "auto") {
      $("cellInspector").textContent = `(${gx * CELL_METERS}m, ${gy * CELL_METERS}m) • AI Recommended: ${sp.shortName} (${sp.rootSpec})${tempStr}`;
    } else {
      const recName = SPECIES_DB[deployedTree.recommendedKey].shortName;
      $("cellInspector").textContent = `(${gx * CELL_METERS}m, ${gy * CELL_METERS}m) • Override: ${sp.shortName} (Auto Rec: ${recName})${tempStr}`;
    }
    return;
  }

  const terrainNames = {
    1: "Building / Concrete (Unplantable)",
    3: "Bare Asphalt Road (Unplantable)",
    4: "Existing Park Greenery",
    5: "Tree-Lined Avenue Corridor"
  };

  if (cell === 0) {
    const suggestedKey = classifyTreeSite(cityMap, gx, gy);
    const sp = SPECIES_DB[suggestedKey];
    $("cellInspector").textContent = `(${gx * CELL_METERS}m, ${gy * CELL_METERS}m) • Soil Suitable for: ${sp.shortName} (${sp.rootSpec})${tempStr}`;
  } else {
    $("cellInspector").textContent = `(${gx * CELL_METERS}m, ${gy * CELL_METERS}m) • ${terrainNames[cell]}${tempStr}`;
  }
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
  speciesOverride = "auto";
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
  $("countAshoka").textContent = "0";
  $("countNeem").textContent = "0";
  $("countPeepal").textContent = "0";
  syncSpeciesOverrideUI();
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
// 7. AI SPECIES & HEAT OPTIMIZER + OVERRIDE
// ==========================================
function runAiOptimization() {
  switchTab("sim");
  stopPlayback();
  const btn = $("runAiBtn");
  btn.disabled = true;
  btn.textContent = "Analyzing Root Zones & Heat...";

  setTimeout(() => {
    const budget = Math.max(1, Math.min(100, parseInt($("maxTreesInput").value, 10) || 25));
    $("maxTreesInput").value = budget;

    speciesOverride = "auto";
    const simCity = new Uint8Array(cityMap);
    const coolingGrid = new Float64Array(GRID_SIZE * GRID_SIZE);
    thermalHistory = [];
    treeLocations = [];

    let currentT = runThermalSimulation(simCity, coolingGrid, params);
    thermalHistory.push(new Float64Array(currentT));

    for (let n = 0; n < budget; n++) {
      let bestIdx = -1;
      let maxHeat = -Infinity;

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

      const bx = bestIdx % GRID_SIZE;
      const by = Math.floor(bestIdx / GRID_SIZE);
      const recommendedKey = classifyTreeSite(simCity, bx, by);

      simCity[bestIdx] = 2;
      coolingGrid[bestIdx] = getEffectiveCooling(recommendedKey);
      treeLocations.push({ x: bx, y: by, recommendedKey });

      currentT = runThermalSimulation(simCity, coolingGrid, params);
      thermalHistory.push(new Float64Array(currentT));
    }

    const total = treeLocations.length;
    isSimulated = true;
    $("treeSlider").disabled = total === 0;
    $("treeSlider").max = total;
    $("treeSlider").value = total;
    $("playPauseBtn").disabled = total === 0;

    btn.disabled = false;
    btn.textContent = "Run AI Species & Heat Search";
    syncSpeciesOverrideUI();
    renderSimCanvas(total);
  }, 25);
}

function applySpeciesOverride(newMode) {
  if (!isSimulated || treeLocations.length === 0) return;

  // Toggle back to "auto" if clicking the already active override card
  speciesOverride = (speciesOverride === newMode) ? "auto" : newMode;
  stopPlayback();

  const simCity = new Uint8Array(cityMap);
  const coolingGrid = new Float64Array(GRID_SIZE * GRID_SIZE);
  thermalHistory = [];

  thermalHistory.push(new Float64Array(runThermalSimulation(simCity, coolingGrid, params)));

  for (let k = 0; k < treeLocations.length; k++) {
    const tree = treeLocations[k];
    const activeKey = getActiveSpeciesKey(tree);
    const cellIdx = idx(tree.x, tree.y);

    simCity[cellIdx] = 2;
    coolingGrid[cellIdx] = getEffectiveCooling(activeKey);
    thermalHistory.push(new Float64Array(runThermalSimulation(simCity, coolingGrid, params)));
  }

  syncSpeciesOverrideUI();
  renderSimCanvas(parseInt($("treeSlider").value, 10));
}

// ==========================================
// 8. EVENT LISTENERS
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

canvas.addEventListener("pointerdown", (e) => {
  isDrawing = true;
  paintAt(e.clientX, e.clientY);
  inspectCell(e.clientX, e.clientY);
});

canvas.addEventListener("pointermove", (e) => {
  if (isDrawing) paintAt(e.clientX, e.clientY);
  inspectCell(e.clientX, e.clientY);
});

window.addEventListener("pointerup", () => { isDrawing = false; });
window.addEventListener("pointercancel", () => { isDrawing = false; });

$("tabSimBtn").addEventListener("click", () => switchTab("sim"));
$("tabParamsBtn").addEventListener("click", () => switchTab("params"));

document.querySelectorAll(".tool-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tool-chip").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentTool = parseInt(btn.dataset.tool, 10);
  });
});

// Interactive Species Override Cards & Auto Button
document.querySelectorAll("#speciesCards .species-card").forEach((card) => {
  card.addEventListener("click", () => applySpeciesOverride(card.dataset.species));
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      applySpeciesOverride(card.dataset.species);
    }
  });
});

$("autoSpeciesBtn").addEventListener("click", () => {
  if (speciesOverride !== "auto") applySpeciesOverride("auto");
});

$("brushSizeInput").addEventListener("input", (e) => {
  brushRadius = parseInt(e.target.value, 10);
  const size = brushRadius * 2 + 1;
  $("brushSizeLabel").textContent = `${size}×${size}`;
});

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
// 9. INITIALIZE ON LOAD
// ==========================================
cityMap = createPakwanGrid();
syncUIWithParams();
syncSpeciesOverrideUI();
renderDesignCanvas();
