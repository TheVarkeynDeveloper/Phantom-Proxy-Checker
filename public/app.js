const VERSION_FORMATS = {
  "1.8":1,"1.8.1":1,"1.8.2":1,"1.8.3":1,"1.8.4":1,"1.8.5":1,"1.8.6":1,"1.8.7":1,"1.8.8":1,"1.8.9":1,
  "1.9":2,"1.9.1":2,"1.9.2":2,"1.9.3":2,"1.9.4":2,"1.10":2,"1.10.1":2,"1.10.2":2,
  "1.11":3,"1.11.1":3,"1.11.2":3,"1.12":3,"1.12.1":3,"1.12.2":3,
  "1.13":4,"1.13.1":4,"1.13.2":4,"1.14":4,"1.14.1":4,"1.14.2":4,"1.14.3":4,"1.14.4":4,
  "1.15":5,"1.15.1":5,"1.15.2":5,"1.16":5,"1.16.1":5,"1.16.2":6,"1.16.3":6,"1.16.4":6,"1.16.5":6,
  "1.17":7,"1.17.1":7,"1.18":8,"1.18.1":8,"1.18.2":8,
  "1.19":9,"1.19.1":9,"1.19.2":9,"1.19.3":12,"1.19.4":13,
  "1.20":15,"1.20.1":15,"1.20.2":18,"1.20.3":22,"1.20.4":22,"1.20.5":32,"1.20.6":32,
  "1.21":34,"1.21.1":34,"1.21.2":42,"1.21.3":42,"1.21.4":46,"1.21.5":55,"1.21.6":63,"1.21.7":64,"1.21.8":64,"1.21.9":69,"1.21.10":69,"1.21.11":75,
  "26.1":84,"26.1.1":84,"26.1.2":84,"26.2":88,"26.3":97.1,"26.4":104,"26.4.1":104
};
const VERSION_LIST = Object.keys(VERSION_FORMATS);
const KIND_LABELS = { block:"BLOK", item:"EŞYA", gui:"ARAYÜZ", crosshair:"CROSSHAIR" };
const LS_KEY = "minecraft-texture-studio-v1";
const CANVAS_LIMIT = 128;
const $ = (id) => document.getElementById(id);
const canvas = $("textureCanvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const gridCanvas = $("gridCanvas");
const gridCtx = gridCanvas.getContext("2d");
let resolution = 16;
let activeKind = "block";
let activeTool = "pen";
let activeColor = "#52d88b";
let zoomLevels = [50,75,100,125,150,200];
let zoomIndex = 2;
let currentUser = null;
let aiConfigured = false;
let currentAtlasData = "";
let assets = [];
let undoStack = [];
let redoStack = [];
let isDrawing = false;
let lastPixel = null;
let toastTimer = null;
let zipTimer = null;
let authMode = "login";

function compareVersions(a, b) {
  const aa = String(a).split(".").map(Number);
  const bb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    const x = aa[i] || 0;
    const y = bb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}
function isNewPackMetadata(version) { return compareVersions(version, "1.21.9") >= 0; }
function isModernCrosshair(version) { return compareVersions(version, "1.20.2") >= 0; }
function isModernTextureFolders(version) { return compareVersions(version, "1.13") >= 0; }
function formatFor(version) { return VERSION_FORMATS[version] || 1; }
function formatParts(format) {
  const parts = String(format).split(".");
  return [Number(parts[0]), Number(parts[1] || 0)];
}
function safeName(value) {
  const v = String(value || "custom_texture").toLowerCase().trim()
    .replace(/[^a-z0-9_./-]+/g, "_")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.png$/i, "");
  return v || "custom_texture";
}
function fileNameFromPath(path) {
  const bits = String(path || "").split("/");
  return (bits[bits.length - 1] || "custom_texture.png").replace(/\.png$/i, "");
}
function defaultPath(kind, name, version) {
  const n = safeName(name).split("/").pop();
  if (kind === "block") return "assets/minecraft/textures/" + (isModernTextureFolders(version) ? "block/" : "blocks/") + n + ".png";
  if (kind === "item") return "assets/minecraft/textures/" + (isModernTextureFolders(version) ? "item/" : "items/") + n + ".png";
  if (kind === "crosshair") {
    return isModernCrosshair(version)
      ? "assets/minecraft/textures/gui/sprites/hud/crosshair.png"
      : "assets/minecraft/textures/gui/crosshair.png";
  }
  return "assets/minecraft/textures/gui/" + n + ".png";
}
function getSelectedVersion() { return $("versionSelect").value || "1.8"; }
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}
function toast(message, isError) {
  const el = $("toast");
  el.textContent = message;
  el.classList.toggle("error", Boolean(isError));
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}
function setSaveState(message) {
  $("saveState").lastChild.textContent = " " + message;
}
function showModal(id) { $(id).classList.remove("hidden"); }
function hideModal(id) { $(id).classList.add("hidden"); }
function api(path, options) {
  const opts = options || {};
  const headers = Object.assign({}, opts.headers || {});
  if (opts.body && !(opts.body instanceof FormData)) headers["Content-Type"] = "application/json";
  return fetch(path, Object.assign({ credentials:"same-origin" }, opts, { headers }))
    .then(async (response) => {
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "İstek tamamlanamadı (" + response.status + ").");
      return payload;
    });
}
function serializeState() {
  return {
    packName: $("packName").value,
    packDescription: $("packDescription").value,
    version: getSelectedVersion(),
    resolution: resolution,
    assets: assets,
    atlas: currentAtlasData,
    draft: canvas.toDataURL("image/png"),
    activeKind: activeKind,
    activeColor: activeColor,
    textureName: $("textureName").value,
    texturePath: $("texturePath").value
  };
}
function persist() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(serializeState()));
    setSaveState("Yerel kayıt açık");
  } catch (error) {
    setSaveState("Kayıt alanı doldu");
    toast("Tarayıcı kayıt alanı doldu. Birkaç eski dokuyu ZIP olarak indirip projeyi hafiflet.", true);
  }
}
function loadStoredState() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (!saved) return;
    $("packName").value = saved.packName || $("packName").value;
    $("packDescription").value = saved.packDescription || $("packDescription").value;
    $("versionSelect").value = VERSION_FORMATS[saved.version] ? saved.version : "1.8";
    resolution = [16,32,64,128].includes(Number(saved.resolution)) ? Number(saved.resolution) : 16;
    $("resolutionSelect").value = String(resolution);
    assets = Array.isArray(saved.assets) ? saved.assets : [];
    currentAtlasData = saved.atlas || "";
    activeKind = ["block","item","gui","crosshair"].includes(saved.activeKind) ? saved.activeKind : "block";
    activeColor = /^#[0-9a-f]{6}$/i.test(saved.activeColor || "") ? saved.activeColor : "#52d88b";
    $("textureName").value = saved.textureName || "custom_texture";
    $("texturePath").value = saved.texturePath || defaultPath(activeKind, $("textureName").value, getSelectedVersion());
    resizeCanvas(resolution, false);
    if (saved.draft) loadDataUrlToCanvas(saved.draft, false);
  } catch (error) {
    console.warn("Local project restore failed", error);
  }
}
function drawGrid() {
  gridCanvas.width = resolution;
  gridCanvas.height = resolution;
  gridCtx.clearRect(0, 0, resolution, resolution);
  if (!$("gridToggle").checked) return;
  gridCtx.strokeStyle = resolution >= 64 ? "rgba(19,33,31,.36)" : "rgba(19,33,31,.48)";
  gridCtx.lineWidth = 0.045;
  gridCtx.beginPath();
  for (let i = 1; i < resolution; i++) {
    gridCtx.moveTo(i, 0);
    gridCtx.lineTo(i, resolution);
    gridCtx.moveTo(0, i);
    gridCtx.lineTo(resolution, i);
  }
  gridCtx.stroke();
}
function updateCanvasDimension() {
  $("canvasDimensions").textContent = resolution + " × " + resolution + " px";
  canvas.classList.remove("zoom-50","zoom-75","zoom-100","zoom-125","zoom-150","zoom-200");
  gridCanvas.classList.remove("zoom-50","zoom-75","zoom-100","zoom-125","zoom-150","zoom-200");
  canvas.classList.add("zoom-" + zoomLevels[zoomIndex]);
  gridCanvas.classList.add("zoom-" + zoomLevels[zoomIndex]);
  $("zoomValue").textContent = zoomLevels[zoomIndex] + "%";
}
function snapshot() {
  if (undoStack.length > 35) undoStack.shift();
  undoStack.push(canvas.toDataURL("image/png"));
  redoStack = [];
  updateUndoRedo();
}
function updateUndoRedo() {
  $("undoButton").disabled = undoStack.length === 0;
  $("redoButton").disabled = redoStack.length === 0;
}
function loadDataUrlToCanvas(dataUrl, recordHistory) {
  const img = new Image();
  img.onload = () => {
    if (recordHistory) snapshot();
    const tmp = document.createElement("canvas");
    tmp.width = resolution;
    tmp.height = resolution;
    const tctx = tmp.getContext("2d");
    tctx.imageSmoothingEnabled = false;
    tctx.clearRect(0, 0, resolution, resolution);
    tctx.drawImage(img, 0, 0, resolution, resolution);
    ctx.clearRect(0, 0, resolution, resolution);
    ctx.drawImage(tmp, 0, 0);
    drawGrid();
    persist();
    queueZipSize();
  };
  img.onerror = () => toast("Görsel açılamadı.", true);
  img.src = dataUrl;
}
function resizeCanvas(nextResolution, keepDrawing) {
  const old = document.createElement("canvas");
  old.width = canvas.width;
  old.height = canvas.height;
  old.getContext("2d").drawImage(canvas, 0, 0);
  resolution = nextResolution;
  canvas.width = resolution;
  canvas.height = resolution;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, resolution, resolution);
  if (keepDrawing) ctx.drawImage(old, 0, 0, resolution, resolution);
  drawGrid();
  updateCanvasDimension();
  updateUndoRedo();
}
function setColor(color) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return;
  activeColor = color.toLowerCase();
  $("colorPicker").value = activeColor;
  $("colorHex").value = activeColor.toUpperCase();
  document.querySelectorAll(".swatch").forEach((node) => node.classList.toggle("selected", node.dataset.color.toLowerCase() === activeColor));
}
function setTool(tool) {
  activeTool = tool;
  document.querySelectorAll("[data-tool]").forEach((node) => node.classList.toggle("active", node.dataset.tool === tool));
}
function pixelFromEvent(event) {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((event.clientX - rect.left) / rect.width * resolution);
  const y = Math.floor((event.clientY - rect.top) / rect.height * resolution);
  return { x: Math.max(0, Math.min(resolution - 1, x)), y: Math.max(0, Math.min(resolution - 1, y)) };
}
function paintPixel(x, y, erase) {
  if (erase) ctx.clearRect(x, y, 1, 1);
  else {
    ctx.fillStyle = activeColor;
    ctx.fillRect(x, y, 1, 1);
  }
}
function drawLine(from, to, erase) {
  let x0 = from.x, y0 = from.y, x1 = to.x, y1 = to.y;
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  while (true) {
    paintPixel(x0, y0, erase);
    if (x0 === x1 && y0 === y1) break;
    const twice = 2 * error;
    if (twice >= dy) { error += dy; x0 += sx; }
    if (twice <= dx) { error += dx; y0 += sy; }
  }
}
function floodFill(startX, startY) {
  const image = ctx.getImageData(0, 0, resolution, resolution);
  const data = image.data;
  const startIndex = (startY * resolution + startX) * 4;
  const target = [data[startIndex],data[startIndex+1],data[startIndex+2],data[startIndex+3]];
  const fillColor = activeColor.match(/[a-f0-9]{2}/gi).map((x) => parseInt(x, 16)).concat(255);
  if (target.every((v, i) => v === fillColor[i])) return;
  const stack = [[startX,startY]];
  const seen = new Uint8Array(resolution * resolution);
  while (stack.length) {
    const point = stack.pop();
    const x = point[0], y = point[1];
    if (x < 0 || x >= resolution || y < 0 || y >= resolution) continue;
    const pixel = y * resolution + x;
    if (seen[pixel]) continue;
    seen[pixel] = 1;
    const index = pixel * 4;
    if (data[index] !== target[0] || data[index+1] !== target[1] || data[index+2] !== target[2] || data[index+3] !== target[3]) continue;
    data[index] = fillColor[0]; data[index+1] = fillColor[1]; data[index+2] = fillColor[2]; data[index+3] = fillColor[3];
    stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);
  }
  ctx.putImageData(image, 0, 0);
}
function canvasPointerDown(event) {
  event.preventDefault();
  const point = pixelFromEvent(event);
  if (activeTool === "picker") {
    const pixel = ctx.getImageData(point.x, point.y, 1, 1).data;
    if (pixel[3] > 0) setColor("#" + [pixel[0],pixel[1],pixel[2]].map((v) => v.toString(16).padStart(2,"0")).join(""));
    setTool("pen");
    return;
  }
  snapshot();
  if (activeTool === "fill") {
    floodFill(point.x, point.y);
    drawGrid();
    persist();
    queueZipSize();
    return;
  }
  isDrawing = true;
  lastPixel = point;
  canvas.setPointerCapture(event.pointerId);
  drawLine(point, point, activeTool === "eraser" || event.button === 2);
}
function canvasPointerMove(event) {
  if (!isDrawing) return;
  const point = pixelFromEvent(event);
  drawLine(lastPixel, point, activeTool === "eraser" || event.buttons === 2);
  lastPixel = point;
}
function canvasPointerUp() {
  if (!isDrawing) return;
  isDrawing = false;
  lastPixel = null;
  drawGrid();
  persist();
  queueZipSize();
}
function updatePathFromInputs() {
  const name = safeName($("textureName").value).split("/").pop();
  $("textureName").value = name;
  $("texturePath").value = defaultPath(activeKind, name, getSelectedVersion());
}
function setKind(kind, resetDraft) {
  activeKind = kind;
  document.querySelectorAll(".category").forEach((node) => node.classList.toggle("active", node.dataset.kind === kind));
  $("activeCategoryLabel").textContent = KIND_LABELS[kind] + " EDITOR";
  if (resetDraft !== false) {
    $("textureName").value = kind === "block" ? "custom_block" : kind === "item" ? "custom_item" : kind === "crosshair" ? "custom_crosshair" : "custom_gui";
    $("texturePath").dataset.custom = "";
    updatePathFromInputs();
  }
  $("legacyAtlasBox").classList.toggle("hidden", kind !== "crosshair" || isModernCrosshair(getSelectedVersion()));
  $("aiPrompt").placeholder = kind === "block" ? "Örn: yosunlu taş, zümrüt damarları ve yumuşak yeşil tonlar..." : kind === "crosshair" ? "Örn: ince, simetrik, turkuaz piksel crosshair..." : kind === "gui" ? "Örn: koyu mor envanter çerçevesi..." : "Örn: buz kristalli, mavi tonlarda elmas kılıç...";
  renderAiState();
}
function updateVersionUI() {
  const version = getSelectedVersion();
  $("packFormat").textContent = formatFor(version);
  $("currentVersionChip").textContent = "JAVA " + version;
  $("stripVersion").textContent = "Java " + version;
  $("stripFormat").textContent = "Format " + formatFor(version);
  $("legacyAtlasBox").classList.toggle("hidden", activeKind !== "crosshair" || isModernCrosshair(version));
  if (!$("texturePath").dataset.custom) updatePathFromInputs();
  queueZipSize();
}
function isValidPackPath(path) {
  return typeof path === "string" && path.length <= 240 && path.endsWith(".png") &&
    !path.startsWith("/") && !path.includes("\\") &&
    path.split("/").every((segment) => segment && segment !== "." && segment !== "..") &&
    path.startsWith("assets/minecraft/");
}
function currentTextureData() { return canvas.toDataURL("image/png"); }
function saveTexture() {
  const name = safeName($("textureName").value).split("/").pop();
  const currentPath = String($("texturePath").value || "").trim();
  if (!isValidPackPath(currentPath)) {
    toast("Dosya yolu assets/minecraft/ ile başlamalı, .png ile bitmeli ve geçerli olmalı.", true);
    return;
  }
  const def = defaultPath(activeKind, name, getSelectedVersion());
  const asset = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(),
    kind: activeKind,
    name: name,
    path: currentPath,
    useDefault: currentPath === def,
    resolution: resolution,
    data: currentTextureData(),
    updatedAt: new Date().toISOString()
  };
  const existing = assets.findIndex((a) => a.path === asset.path && a.kind === asset.kind);
  if (existing >= 0) assets.splice(existing, 1, asset);
  else assets.push(asset);
  $("textureName").value = name;
  renderAssets();
  persist();
  queueZipSize();
  toast("Doku kütüphaneye eklendi.");
}
function renderAssets() {
  const list = $("assetList");
  list.replaceChildren();
  $("assetCount").textContent = String(assets.length);
  $("stripAssetCount").textContent = assets.length + " doku";
  if (!assets.length) {
    const empty = document.createElement("div");
    empty.className = "empty-assets";
    empty.textContent = "Henüz kaydedilmiş doku yok.";
    list.appendChild(empty);
    return;
  }
  assets.forEach((asset, index) => {
    const row = document.createElement("div");
    row.className = "asset-row";
    const img = document.createElement("img");
    img.className = "asset-thumb";
    img.src = asset.data;
    img.alt = "";
    const meta = document.createElement("div");
    meta.className = "asset-meta";
    const title = document.createElement("strong");
    title.textContent = asset.name;
    const subtitle = document.createElement("small");
    subtitle.textContent = KIND_LABELS[asset.kind] + " · " + asset.resolution + "px";
    meta.append(title, subtitle);
    const load = document.createElement("button");
    load.className = "asset-load";
    load.type = "button";
    load.textContent = "↗";
    load.title = "Düzenle";
    load.addEventListener("click", () => {
      setKind(asset.kind);
      $("textureName").value = asset.name;
      $("texturePath").value = asset.path;
      $("texturePath").dataset.custom = asset.useDefault ? "" : "1";
      resolution = Number(asset.resolution) || 16;
      $("resolutionSelect").value = String(resolution);
      resizeCanvas(resolution, false);
      loadDataUrlToCanvas(asset.data, false);
      toast("Doku düzenleme alanına yüklendi.");
    });
    const remove = document.createElement("button");
    remove.className = "asset-load";
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Sil";
    remove.addEventListener("click", () => {
      if (!confirm('"' + asset.name + '" dokusunu kütüphaneden silmek istiyor musun?')) return;
      assets.splice(index,1);
      renderAssets();
      persist();
      queueZipSize();
    });
    row.append(img,meta,load,remove);
    list.appendChild(row);
  });
}
function resolveAssetPath(asset) {
  if (asset.kind === "crosshair") {
    if (!isModernCrosshair(getSelectedVersion())) return "assets/minecraft/textures/gui/icons.png";
    return "assets/minecraft/textures/gui/sprites/hud/crosshair.png";
  }
  if (asset.useDefault) return defaultPath(asset.kind, asset.name, getSelectedVersion());
  return asset.path;
}
function makePackMeta() {
  const version = getSelectedVersion();
  const format = formatFor(version);
  const pack = { description: $("packDescription").value.trim() || $("packName").value.trim() || "Minecraft Texture Studio" };
  if (isNewPackMetadata(version)) {
    pack.min_format = formatParts(format);
    pack.max_format = formatParts(format);
  } else {
    pack.pack_format = format;
  }
  return JSON.stringify({ pack }, null, 2);
}
function loadImage(dataUrl) {
  return new Promise((resolve,reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Görsel okunamadı."));
    img.src = dataUrl;
  });
}
async function buildZip() {
  if (!window.JSZip) throw new Error("ZIP kütüphanesi yüklenemedi. Sayfayı yenile.");
  const zip = new JSZip();
  const packName = safeName($("packName").value).replace(/\//g,"-") || "minecraft-resource-pack";
  zip.file("pack.mcmeta", makePackMeta());
  const written = new Set();
  for (const asset of assets) {
    const path = resolveAssetPath(asset);
    if (!isValidPackPath(path)) throw new Error("Geçersiz dosya yolu: " + path);
    if (asset.kind === "crosshair" && !isModernCrosshair(getSelectedVersion())) {
      if (!currentAtlasData) throw new Error("Bu Minecraft sürümünde crosshair için icons.png atlası yüklemelisin. Diğer dokular hazır.");
      if (!written.has(path)) {
        const base = await loadImage(currentAtlasData);
        const output = document.createElement("canvas");
        output.width = base.naturalWidth;
        output.height = base.naturalHeight;
        const out = output.getContext("2d");
        out.imageSmoothingEnabled = false;
        out.drawImage(base,0,0);
        const crosshair = await loadImage(asset.data);
        out.drawImage(crosshair,0,0,16,16);
        const data = output.toDataURL("image/png").split(",")[1];
        zip.file(path,data,{base64:true});
        written.add(path);
      }
      continue;
    }
    if (written.has(path)) throw new Error("Aynı dosya yoluna birden fazla doku eklenmiş: " + path);
    zip.file(path,asset.data.split(",")[1],{base64:true});
    written.add(path);
  }
  const blob = await zip.generateAsync({type:"blob",compression:"DEFLATE",compressionOptions:{level:6}});
  return {blob, filename:packName + "-" + getSelectedVersion() + ".zip"};
}
async function refreshZipSize() {
  try {
    const result = await buildZip();
    $("zipSize").textContent = formatBytes(result.blob.size);
  } catch (error) {
    $("zipSize").textContent = error.message.includes("icons.png") ? "icons.png gerekli" : "—";
  }
}
function queueZipSize() {
  clearTimeout(zipTimer);
  zipTimer = setTimeout(refreshZipSize, 450);
}
async function downloadZip() {
  try {
    const result = await buildZip();
    const url = URL.createObjectURL(result.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = result.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast("ZIP dosyası oluşturuldu · " + formatBytes(result.blob.size));
  } catch (error) {
    toast(error.message || "ZIP oluşturulamadı.", true);
  }
}
async function loadProjectImage(file, asAtlas) {
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) {
    toast("Görsel en fazla 8 MB olabilir.", true);
    return;
  }
  if (asAtlas && file.type !== "image/png") {
    toast("Eski sürüm atlası PNG olmalı.", true);
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (asAtlas) {
      currentAtlasData = String(reader.result);
      $("atlasStatus").textContent = "icons.png yüklendi · " + formatBytes(file.size);
      persist();
      queueZipSize();
      toast("Eski sürüm crosshair atlası eklendi.");
      return;
    }
    loadDataUrlToCanvas(String(reader.result), true);
    toast("Görsel çizim alanına aktarıldı.");
  };
  reader.onerror = () => toast("Dosya okunamadı.", true);
  reader.readAsDataURL(file);
}
async function fetchImageConfig() {
  try {
    const config = await api("/api/config");
    aiConfigured = Boolean(config.aiConfigured);
  } catch {
    aiConfigured = false;
  }
  renderAiState();
}
function renderAiState() {
  const vip = Boolean(currentUser && currentUser.isVip);
  const button = $("aiGenerate");
  button.disabled = !vip || !aiConfigured;
  $("vipStatus").textContent = vip ? (currentUser.isAdmin ? "Yönetici · VIP aktif" : "VIP üyeliğin aktif") : "Yalnızca VIP üyeler";
  if (!vip) {
    $("aiHint").textContent = "VIP üyelik gerekli";
    $("aiMessage").textContent = "Bu araç yalnızca VIP üyeler tarafından kullanılabilir.";
  } else if (!aiConfigured) {
    $("aiHint").textContent = "Sağlayıcı anahtarı bekleniyor";
    $("aiMessage").textContent = "Hesabın VIP. AI üretimi, site sahibinin Render ortamına OPENAI_API_KEY eklemesinden sonra açılır.";
  } else {
    $("aiHint").textContent = "VIP AI görsel üretimi hazır";
    $("aiMessage").textContent = "İstekler sunucu üzerinden gönderilir. Saatlik kullanım sınırı uygulanır.";
  }
}
async function generateAiTexture() {
  const prompt = $("aiPrompt").value.trim();
  if (!prompt) {
    toast("Önce nasıl bir doku istediğini yaz.", true);
    return;
  }
  const button = $("aiGenerate");
  const oldText = button.textContent;
  button.disabled = true;
  button.textContent = "ÜRETİLİYOR…";
  $("aiMessage").textContent = "AI görseli hazırlanıyor. Bu işlem biraz sürebilir.";
  try {
    const result = await api("/api/ai/generate", {
      method:"POST",
      body:JSON.stringify({prompt:prompt,kind:activeKind})
    });
    const dataUrl = "data:" + result.mimeType + ";base64," + result.imageBase64;
    await new Promise((resolve,reject) => {
      const img = new Image();
      img.onload = () => {
        snapshot();
        ctx.clearRect(0,0,resolution,resolution);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img,0,0,resolution,resolution);
        drawGrid();
        persist();
        queueZipSize();
        resolve();
      };
      img.onerror = () => reject(new Error("AI görseli tarayıcıda açılamadı."));
      img.src = dataUrl;
    });
    $("aiMessage").textContent = "Görsel hazır. Beğendiysen kütüphaneye ekle.";
    toast("AI dokusu editöre aktarıldı.");
  } catch (error) {
    $("aiMessage").textContent = error.message;
    toast(error.message, true);
  } finally {
    renderAiState();
    button.textContent = oldText;
    button.disabled = !(currentUser && currentUser.isVip && aiConfigured);
  }
}
async function refreshCurrentUser() {
  try {
    const data = await api("/api/me");
    currentUser = data.user;
  } catch {
    currentUser = null;
  }
  updateAccountButton();
  renderAiState();
}
function updateAccountButton() {
  const button = $("accountButton");
  if (!currentUser) {
    button.textContent = "Hesap / Giriş";
    return;
  }
  button.textContent = (currentUser.isVip ? "✦ " : "") + "HESABIM · " + currentUser.displayName;
}
function renderProfile() {
  if (!currentUser) return;
  $("profileInfo").replaceChildren();
  const lines = [
    ["Kullanıcı",currentUser.displayName],
    ["E-posta",currentUser.email],
    ["Üyelik",currentUser.isVip ? "VIP" : "Standart"],
    ["Yetki",currentUser.isAdmin ? "Yönetici" : "Üye"]
  ];
  lines.forEach((line) => {
    const p = document.createElement("div");
    const b = document.createElement("strong");
    b.textContent = line[0] + ": ";
    p.append(b,document.createTextNode(line[1]));
    $("profileInfo").appendChild(p);
  });
  $("claimAdmin").classList.toggle("hidden", currentUser.isAdmin);
  $("adminTools").classList.toggle("hidden", !currentUser.isAdmin);
  if (currentUser.isAdmin) loadAdminUsers();
}
async function loadAdminUsers() {
  try {
    const data = await api("/api/admin/users");
    const list = $("userList");
    list.replaceChildren();
    data.users.forEach((user) => {
      const row = document.createElement("div");
      row.className = "user-row";
      const details = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = user.displayName + (user.isAdmin ? " · YÖNETİCİ" : "");
      const email = document.createElement("small");
      email.textContent = user.email + " · " + (user.isVip ? "VIP" : "Standart");
      details.append(name,email);
      row.append(details);
      if (!user.isAdmin) {
        const toggle = document.createElement("button");
        toggle.className = "button " + (user.isVip ? "button-ghost" : "button-primary");
        toggle.textContent = user.isVip ? "VIP KAPAT" : "VIP VER";
        toggle.addEventListener("click", async () => {
          try {
            await api("/api/admin/users/" + encodeURIComponent(user.id) + "/vip", {
              method:"PATCH",body:JSON.stringify({isVip:!user.isVip})
            });
            await loadAdminUsers();
            toast(user.displayName + " üyeliği güncellendi.");
          } catch (error) { toast(error.message,true); }
        });
        row.append(toggle);
      }
      list.append(row);
    });
  } catch (error) {
    $("userList").textContent = error.message;
  }
}
function switchAuthMode(mode) {
  authMode = mode;
  document.querySelectorAll("[data-auth-mode]").forEach((node) => node.classList.toggle("active",node.dataset.authMode === mode));
  const registering = mode === "register";
  $("authTitle").textContent = registering ? "Hesabını oluştur." : "Hesabına giriş yap.";
  $("authName").classList.toggle("hidden",!registering);
  $("authNameLabel").classList.toggle("hidden",!registering);
  $("authName").required = registering;
  $("authPassword").autocomplete = registering ? "new-password" : "current-password";
  $("authSubmit").textContent = registering ? "HESAP OLUŞTUR" : "GİRİŞ YAP";
  $("authMessage").textContent = "";
}
async function submitAuth(event) {
  event.preventDefault();
  const body = {
    email:$("authEmail").value.trim(),
    password:$("authPassword").value
  };
  if (authMode === "register") body.displayName = $("authName").value.trim();
  try {
    const result = await api("/api/auth/" + authMode,{method:"POST",body:JSON.stringify(body)});
    currentUser = result.user;
    hideModal("authModal");
    updateAccountButton();
    renderAiState();
    if (authMode === "register") { renderProfile(); showModal("profileModal"); }
    toast(authMode === "register" ? "Hesabın oluşturuldu. Hesap paneli açıldı." : "Giriş başarılı.");
    $("authForm").reset();
  } catch (error) {
    $("authMessage").textContent = error.message;
  }
}
async function claimAdmin(event) {
  event.preventDefault();
  try {
    const result = await api("/api/admin/claim",{method:"POST",body:JSON.stringify({token:$("adminToken").value})});
    currentUser = result.user;
    $("adminMessage").textContent = result.message;
    hideModal("adminModal");
    renderAiState();
    updateAccountButton();
    toast("Yönetici ve VIP yetkisi etkinleştirildi.");
    renderProfile();
  } catch (error) {
    $("adminMessage").textContent = error.message;
  }
}
function bindEvents() {
  $("categoryGrid").addEventListener("click",(event) => {
    const button = event.target.closest("[data-kind]");
    if (!button) return;
    setKind(button.dataset.kind);
  });
  $("textureCanvas").addEventListener("pointerdown",canvasPointerDown);
  $("textureCanvas").addEventListener("pointermove",canvasPointerMove);
  $("textureCanvas").addEventListener("pointerup",canvasPointerUp);
  $("textureCanvas").addEventListener("pointercancel",canvasPointerUp);
  $("textureCanvas").addEventListener("contextmenu",(event) => event.preventDefault());
  document.querySelectorAll("[data-tool]").forEach((button) => button.addEventListener("click",() => setTool(button.dataset.tool)));
  $("undoButton").addEventListener("click",() => {
    if (!undoStack.length) return;
    redoStack.push(canvas.toDataURL("image/png"));
    const previous = undoStack.pop();
    loadDataUrlToCanvas(previous,false);
    updateUndoRedo();
  });
  $("redoButton").addEventListener("click",() => {
    if (!redoStack.length) return;
    undoStack.push(canvas.toDataURL("image/png"));
    const next = redoStack.pop();
    loadDataUrlToCanvas(next,false);
    updateUndoRedo();
  });
  $("clearButton").addEventListener("click",() => {
    if (!confirm("Çizim alanını temizlemek istiyor musun?")) return;
    snapshot();
    ctx.clearRect(0,0,resolution,resolution);
    drawGrid();
    persist();
    queueZipSize();
  });
  $("gridToggle").addEventListener("change",drawGrid);
  $("zoomOut").addEventListener("click",() => { zoomIndex = Math.max(0,zoomIndex-1); updateCanvasDimension(); });
  $("zoomIn").addEventListener("click",() => { zoomIndex = Math.min(zoomLevels.length-1,zoomIndex+1); updateCanvasDimension(); });
  $("resolutionSelect").addEventListener("change",() => {
    const next = Number($("resolutionSelect").value);
    if (![16,32,64,128].includes(next)) return;
    snapshot();
    resizeCanvas(next,true);
    persist();
    queueZipSize();
  });
  $("versionSelect").addEventListener("change",() => {
    $("texturePath").dataset.custom = "";
    updateVersionUI();
    persist();
  });
  $("textureName").addEventListener("change",() => {
    $("texturePath").dataset.custom = "";
    updatePathFromInputs();
    persist();
  });
  $("texturePath").addEventListener("input",() => {
    $("texturePath").dataset.custom = "1";
  });
  $("packName").addEventListener("input",() => { persist(); queueZipSize(); });
  $("packDescription").addEventListener("input",() => { persist(); queueZipSize(); });
  $("colorPicker").addEventListener("input",(event) => setColor(event.target.value));
  $("colorHex").addEventListener("change",(event) => setColor(event.target.value));
  $("palette").addEventListener("click",(event) => {
    const swatch = event.target.closest(".swatch");
    if (swatch) setColor(swatch.dataset.color);
  });
  $("addColorButton").addEventListener("click",() => {
    const palette = $("palette");
    const button = document.createElement("button");
    button.className = "swatch";
    button.dataset.color = activeColor;
    button.style.setProperty("--swatch",activeColor);
    button.title = activeColor;
    palette.append(button);
    button.click();
  });
  $("imageUpload").addEventListener("change",(event) => loadProjectImage(event.target.files[0],false));
  $("atlasUpload").addEventListener("change",(event) => loadProjectImage(event.target.files[0],true));
  $("saveTexture").addEventListener("click",saveTexture);
  $("exportButton").addEventListener("click",downloadZip);
  $("exportTop").addEventListener("click",downloadZip);
  $("aiGenerate").addEventListener("click",generateAiTexture);
  $("accountButton").addEventListener("click",() => {
    if (!currentUser) { switchAuthMode("login"); showModal("authModal"); }
    else { renderProfile(); showModal("profileModal"); }
  });
  document.querySelectorAll("[data-auth-mode]").forEach((button) => button.addEventListener("click",() => switchAuthMode(button.dataset.authMode)));
  $("authForm").addEventListener("submit",submitAuth);
  $("adminForm").addEventListener("submit",claimAdmin);
  $("claimAdmin").addEventListener("click",() => { hideModal("profileModal"); showModal("adminModal"); });
  $("logoutButton").addEventListener("click",async () => {
    try { await api("/api/auth/logout",{method:"POST"}); } catch {}
    currentUser = null;
    hideModal("profileModal");
    updateAccountButton();
    renderAiState();
    toast("Oturum kapatıldı.");
  });
  document.querySelectorAll("[data-close-modal]").forEach((button) => button.addEventListener("click",() => hideModal(button.dataset.closeModal)));
  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => backdrop.addEventListener("click",(event) => {
    if (event.target === backdrop) backdrop.classList.add("hidden");
  }));
  document.addEventListener("keydown",(event) => {
    if (event.target.matches("input,textarea,select")) return;
    if (event.key.toLowerCase() === "b") setTool("pen");
    if (event.key.toLowerCase() === "e") setTool("eraser");
    if (event.key.toLowerCase() === "g") setTool("fill");
    if (event.key.toLowerCase() === "i") setTool("picker");
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      $("undoButton").click();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      $("redoButton").click();
    }
  });
}
function initVersions() {
  const select = $("versionSelect");
  select.replaceChildren();
  VERSION_LIST.forEach((version) => {
    const option = document.createElement("option");
    option.value = version;
    option.textContent = "Java " + version;
    select.append(option);
  });
  select.value = "1.8";
}
async function init() {
  initVersions();
  loadStoredState();
  $("versionSelect").value = VERSION_FORMATS[getSelectedVersion()] ? getSelectedVersion() : "1.8";
  updateVersionUI();
  setKind(activeKind, false);
  setColor(activeColor);
  updateUndoRedo();
  renderAssets();
  bindEvents();
  if (currentAtlasData) $("atlasStatus").textContent = "icons.png yerel kayıttan yüklendi.";
  await Promise.all([fetchImageConfig(),refreshCurrentUser()]);
  queueZipSize();
}
document.addEventListener("DOMContentLoaded",init);
