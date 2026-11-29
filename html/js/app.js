import { V86 } from "https://cdn.jsdelivr.net/npm/v86@0.5.494/build/libv86.mjs";
import { CATALOG, FAMILY_LABELS } from "./catalog.js";

const V86_VERSION = "0.5.494";
const WASM_PATH = `https://cdn.jsdelivr.net/npm/v86@${V86_VERSION}/build/v86.wasm`;
const BIOS_URLS = [
  "https://cdn.jsdelivr.net/gh/copy/v86@master/bios/seabios.bin",
  "https://copy.sh/v86/bios/seabios.bin",
];
const VGABIOS_URLS = [
  "https://cdn.jsdelivr.net/gh/copy/v86@master/bios/vgabios.bin",
  "https://copy.sh/v86/bios/vgabios.bin",
];

const $ = (id) => document.getElementById(id);

const els = {
  osSearch: $("osSearch"),
  osList: $("osList"),
  osInfo: $("osInfo"),
  settingsBox: $("settingsBox"),
  memSize: $("memSize"),
  bootOrder: $("bootOrder"),
  noAudio: $("noAudio"),
  acpi: $("acpi"),
  netOn: $("netOn"),
  corsProxy: $("corsProxy"),
  progressBox: $("progressBox"),
  progressLabel: $("progressLabel"),
  progressFill: $("progressFill"),
  startBtn: $("startBtn"),
  screenWrap: $("screenWrap"),
  screenContainer: $("screen_container"),
  pauseBtn: $("pauseBtn"),
  resetBtn: $("resetBtn"),
  fsBtn: $("fsBtn"),
  shotBtn: $("shotBtn"),
  snapSaveBtn: $("snapSaveBtn"),
  snapLoadFile: $("snapLoadFile"),
  speedInfo: $("speedInfo"),
  topStatus: $("topStatus"),
  log: $("log"),
  customSlot: $("customSlot"),
  customSource: $("customSource"),
  customFile: $("customFile"),
  customUrl: $("customUrl"),
  custom9p: $("custom9p"),
  customBoot: $("customBoot"),
  sendPath: $("sendPath"),
  sendFile: $("sendFile"),
  sendBtn: $("sendBtn"),
  cacheImgBtn: $("cacheImgBtn"),
  getPath: $("getPath"),
  getBtn: $("getBtn"),
  fsHint: $("fsHint"),
  savedImages: $("savedImages"),
  savedSnaps: $("savedSnaps"),
};

let emulator = null;
let selectedProfile = null;
let biosCache = null;

/* ============================ Лог ============================ */

function log(msg, cls = "") {
  const line = document.createElement("div");
  if (cls) line.className = cls;
  const t = new Date().toLocaleTimeString();
  line.textContent = `[${t}] ${msg}`;
  els.log.appendChild(line);
  els.log.scrollTop = els.log.scrollHeight;
}

function setStatus(text) {
  els.topStatus.textContent = text;
}

/* ============================ IndexedDB ============================ */

const DB_NAME = "webpc-store";
const DB_STORE = "kv";

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readonly");
    const req = tx.objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbKeys(prefix) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readonly");
    const req = tx.objectStore(DB_STORE).getAllKeys();
    req.onsuccess = () => resolve(req.result.filter((k) => k.startsWith(prefix)));
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ============================ Скачивание образа ============================ */

function showProgress(label) {
  els.progressBox.classList.remove("hidden");
  els.progressLabel.textContent = label;
  els.progressFill.style.width = "0%";
}

function hideProgress() {
  els.progressBox.classList.add("hidden");
}

function proxyWrap(url) {
  const proxy = els.corsProxy.value.trim();
  if (!proxy) return null;
  return proxy.endsWith("=") ? proxy + encodeURIComponent(url) : proxy + url;
}

async function fetchWithProgress(url, onChunk) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} для ${url}`);
  const total = Number(resp.headers.get("content-length")) || 0;
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onChunk(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out.buffer;
}

async function fetchImage(url, name) {
  showProgress(`Скачивание образа «${name}»…`);
  const onChunk = (loaded, total) => {
    if (total) {
      const pct = Math.min(100, (loaded / total) * 100);
      els.progressFill.style.width = pct.toFixed(1) + "%";
      els.progressLabel.textContent =
        `Скачивание «${name}»: ${(loaded / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} МБ`;
    } else {
      els.progressLabel.textContent = `Скачивание «${name}»: ${(loaded / 1048576).toFixed(1)} МБ`;
    }
  };
  try {
    const buf = await fetchWithProgress(url, onChunk);
    return buf;
  } catch (err) {
    const viaProxy = proxyWrap(url);
    if (viaProxy) {
      log(`Прямое скачивание не удалось (${err.message}), пробую через CORS-прокси…`);
      return await fetchWithProgress(viaProxy, onChunk);
    }
    throw new Error(
      `${err.message}. Если это ошибка CORS — укажите CORS-прокси в настройках или скачайте файл и загрузите его вручную.`
    );
  } finally {
    hideProgress();
  }
}

async function getBios() {
  if (biosCache) return biosCache;
  showProgress("Загрузка BIOS…");
  const load = async (urls) => {
    let lastErr;
    for (const url of urls) {
      try {
        return await fetchWithProgress(url, () => {});
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  };
  biosCache = {
    bios: { buffer: await load(BIOS_URLS) },
    vga_bios: { buffer: await load(VGABIOS_URLS) },
  };
  hideProgress();
  log("BIOS загружен", "ok");
  return biosCache;
}

/* ============================ Каталог ОС ============================ */

function renderCatalog() {
  const query = els.osSearch.value.trim().toLowerCase();
  els.osList.innerHTML = "";
  let currentFamily = null;

  for (const p of CATALOG) {
    const haystack = (p.name + " " + p.desc).toLowerCase();
    if (query && !haystack.includes(query)) continue;

    if (p.family !== currentFamily) {
      currentFamily = p.family;
      const fam = document.createElement("div");
      fam.className = "os-family";
      const h = document.createElement("h4");
      h.textContent = FAMILY_LABELS[p.family] || p.family;
      fam.appendChild(h);
      els.osList.appendChild(fam);
    }

    const btn = document.createElement("button");
    btn.className = "os-item";
    btn.dataset.id = p.id;
    const badge = p.ready
      ? '<span class="badge badge-ok">готов</span>'
      : '<span class="badge badge-own">нужен свой образ</span>';
    btn.innerHTML =
      `<div class="name">${p.name}${badge}</div><div class="desc">${p.desc}</div>`;
    btn.addEventListener("click", () => selectProfile(p));
    els.osList.appendChild(btn);
  }
}

function markSelected(id) {
  document.querySelectorAll(".os-item").forEach((el) => {
    el.classList.toggle("selected", el.dataset.id === id);
  });
}

function selectProfile(p) {
  selectedProfile = p;
  markSelected(p.id);
  showProfileInfo(p);
  if (p.ready) {
    els.startBtn.disabled = false;
    els.startBtn.textContent = `▶ Запустить ${p.name}`;
    if (p.memMB) els.memSize.value = String(chooseMem(p.memMB));
  } else {
    els.startBtn.disabled = true;
    els.startBtn.textContent = "Загрузите свой образ ↓";
    showProfileInfo(p, true);
  }
}

function chooseMem(recommended) {
  const opts = [...els.memSize.options].map((o) => Number(o.value));
  const ok = opts.filter((v) => v >= recommended);
  return ok.length ? Math.min(...ok) : opts[opts.length - 1];
}

function showProfileInfo(p, needImage = false) {
  els.osInfo.classList.remove("hidden");
  if (needImage) {
    els.osInfo.innerHTML =
      `<b>${p.name}</b><p>${p.desc}</p>` +
      (p.hint ? `<p class="hint">${p.hint}</p>` : "") +
      `<p>Загрузите образ (<code>${mediumLabel(p.medium)}</code>) ниже:</p>`;
    const input = document.createElement("input");
    input.type = "file";
    input.id = "ownImageFile";
    els.osInfo.appendChild(input);
    input.addEventListener("change", () => {
      if (input.files[0]) {
        els.startBtn.disabled = false;
        els.startBtn.textContent = `▶ Запустить ${p.name} (${input.files[0].name})`;
      }
    });
  } else {
    els.osInfo.innerHTML =
      `<b>${p.name}</b>` +
      (p.sizeMB ? ` <span class="hint">~${p.sizeMB} МБ</span>` : "") +
      `<p>${p.desc}</p>` +
      `<p class="hint">Образ будет скачан с официального хоста образов v86 (copy.sh). Можно закэшировать в браузере кнопкой «Сохранить образ» справа после запуска.</p>`;
  }
}

function mediumLabel(medium) {
  return { cdrom: "ISO для CD-ROM", hda: "образ жёсткого диска", fda: "образ дискеты", bzimage: "bzImage ядра" }[medium] || medium;
}

/* ============================ Запуск ВМ ============================ */

function stopEmulator() {
  if (emulator) {
    try { emulator.destroy(); } catch (e) { /* уже остановлен */ }
    emulator = null;
  }
  els.screenWrap.classList.add("hidden");
  els.pauseBtn.textContent = "⏸ Пауза";
}

function buildImageSource(profile) {
  // Возвращает часть конфига v86, соответствующую носителю.
  if (profile.url) {
    return { [profile.medium]: { buffer: profile.buffer } };
  }
  const input = document.getElementById("ownImageFile");
  if (!input || !input.files[0]) throw new Error("Образ не выбран");
  return { [profile.medium]: { buffer: null, _file: input.files[0] } };
}

async function launch(config) {
  stopEmulator();
  setStatus("Загрузка BIOS и запуск…");
  const bios = await getBios();
  const { fs: wantFs, fsProfile, ...imageConfig } = config;

  const opts = {
    ...bios,
    wasm_path: WASM_PATH,
    screen_container: els.screenContainer,
    memory_size: Number(els.memSize.value) * 1024 * 1024,
    vga_memory_size: 8 * 1024 * 1024,
    autostart: true,
    boot_order: els.bootOrder.value === "auto" ? 0 : Number(els.bootOrder.value),
    disable_speaker: els.noAudio.checked,
    acpi: els.acpi.checked,
    disable_keyboard: false,
    disable_mouse: false,
  };

  for (const [key, val] of Object.entries(imageConfig)) {
    if (val && val._file) {
      const buf = await val._file.arrayBuffer();
      delete val._file;
      opts[key] = { buffer: buf };
    } else {
      opts[key] = val;
    }
  }

  if (wantFs) {
    opts.filesystem = {};
  }

  if (els.netOn.checked) {
    opts.net_device = { type: "ne2k", relay_url: "wss://relay.widgetry.org/" };
  }

  emulator = new V86(opts);

  emulator.add_listener("emulator-started", () => {
    setStatus("ВМ работает");
    log("ВМ запущена", "ok");
  });
  emulator.add_listener("emulator-stopped", () => setStatus("ВМ на паузе"));
  emulator.add_listener("download-error", (e) => log(`Ошибка загрузки: ${e.file_name}`, "err"));

  els.screenWrap.classList.remove("hidden");
  els.screenContainer.focus();

  els.fsHint.textContent = fsProfile?.mountHint
    ? `9p включён. В гостевой Linux-системе смонтируйте: ${fsProfile.mountHint}. После этого «Отправить файл» положит файл в /mnt/host, а «Скачать» прочитает его оттуда.`
    : "9p работает только в ОС с поддержкой virtio-9p (современный Linux). Для DOS/Windows обмениваться файлами через 9p нельзя.";

  startSpeedTimer();
}

els.startBtn.addEventListener("click", async () => {
  if (!selectedProfile) return;
  try {
    els.startBtn.disabled = true;
    els.startBtn.textContent = "Подготовка…";
    const config = {};

    if (selectedProfile.url) {
      const cacheKey = `img:${selectedProfile.id}`;
      let buf = await idbGet(cacheKey);
      if (buf) {
        log(`Образ «${selectedProfile.name}» загружен из кэша браузера`, "ok");
      } else {
        buf = await fetchImage(selectedProfile.url, selectedProfile.name);
      }
      config[selectedProfile.medium] = { buffer: buf };
      selectedProfile.buffer = buf;
      if (selectedProfile.fs) {
        config.fs = true;
        config.fsProfile = selectedProfile;
      }
    } else {
      const src = buildImageSource(selectedProfile);
      Object.assign(config, src);
    }

    await launch(config);
    els.startBtn.textContent = "✓ ВМ запущена — управление на панели экрана";
  } catch (err) {
    log(err.message, "err");
    setStatus("Ошибка запуска");
    els.startBtn.disabled = false;
    if (selectedProfile) {
      els.startBtn.textContent = `▶ Запустить ${selectedProfile.name}`;
    }
  }
});

/* ============================ Панель управления ============================ */

els.pauseBtn.addEventListener("click", async () => {
  if (!emulator) return;
  if (emulator.is_running()) {
    await emulator.stop();
    els.pauseBtn.textContent = "▶ Продолжить";
    setStatus("ВМ на паузе");
  } else {
    await emulator.run();
    els.pauseBtn.textContent = "⏸ Пауза";
    setStatus("ВМ работает");
  }
});

els.resetBtn.addEventListener("click", () => {
  if (emulator) {
    emulator.restart();
    log("Reset отправлен");
  }
});

els.fsBtn.addEventListener("click", () => {
  if (emulator) emulator.screen_go_fullscreen();
});

els.shotBtn.addEventListener("click", () => {
  if (!emulator) return;
  const img = emulator.screen_make_screenshot();
  const a = document.createElement("a");
  a.href = img.src;
  a.download = `webpc-screenshot-${Date.now()}.png`;
  a.click();
  log("Скриншот сохранён", "ok");
});

function startSpeedTimer() {
  let last = emulator ? emulator.get_instruction_counter() : 0;
  const timer = setInterval(() => {
    if (!emulator) {
      clearInterval(timer);
      return;
    }
    const now = emulator.get_instruction_counter();
    const mips = Math.max(0, now - last) / 1e6;
    last = now;
    els.speedInfo.textContent = `${mips.toFixed(1)} mIPS`;
  }, 1000);
}

/* ============================ Снапшоты ============================ */

els.snapSaveBtn.addEventListener("click", async () => {
  if (!emulator) return;
  try {
    setStatus("Сохранение снапшота…");
    const state = await emulator.save_state();
    const name = `snap-${selectedProfile?.id || "custom"}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    await idbPut(`snap:${name}`, state);
    log(`Снапшот «${name}» сохранён в браузере`, "ok");
    refreshSavedLists();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([state]));
    a.download = `${name}.v86state`;
    a.click();
    setStatus("ВМ работает");
  } catch (err) {
    log(`Не удалось сохранить снапшот: ${err.message}`, "err");
  }
});

els.snapLoadFile.addEventListener("change", async () => {
  if (!emulator || !els.snapLoadFile.files[0]) return;
  try {
    const buf = await els.snapLoadFile.files[0].arrayBuffer();
    await emulator.stop();
    await emulator.restore_state(buf);
    await emulator.run();
    log("Состояние восстановлено из файла", "ok");
  } catch (err) {
    log(`Не удалось восстановить состояние: ${err.message}`, "err");
  }
});

/* ============================ Обмен файлами (9p) ============================ */

els.sendBtn.addEventListener("click", async () => {
  if (!emulator) return log("ВМ не запущена", "err");
  const path = els.sendPath.value.trim();
  const file = els.sendFile.files[0];
  if (!path || !file) return log("Укажите путь и выберите файл", "err");
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    await emulator.create_file(path, data);
    log(`Файл «${file.name}» отправлен в ОС как «${path}»`, "ok");
  } catch (err) {
    log(`Не удалось отправить файл: ${err.message}. Вероятно, в гостевой ОС нет смонтированного 9p.`, "err");
  }
});

els.getBtn.addEventListener("click", async () => {
  if (!emulator) return log("ВМ не запущена", "err");
  const path = els.getPath.value.trim();
  if (!path) return log("Укажите путь к файлу в гостевой ОС", "err");
  try {
    const data = await emulator.read_file(path);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data]));
    a.download = path.split("/").pop() || "file";
    a.click();
    log(`Файл «${path}» скачан из ОС (${(data.length / 1024).toFixed(1)} КБ)`, "ok");
  } catch (err) {
    log(`Не удалось прочитать «${path}»: ${err.message}. Проверьте путь и что 9p смонтирован.`, "err");
  }
});

/* ============================ Своя сборка ============================ */

function updateCustomInputs() {
  const isUpload = els.customSource.value === "upload";
  els.customFile.classList.toggle("hidden", !isUpload);
  els.customUrl.classList.toggle("hidden", isUpload);
}
els.customSource.addEventListener("change", updateCustomInputs);
updateCustomInputs();

els.customBoot.addEventListener("click", async () => {
  try {
    const slot = els.customSlot.value;
    const isUpload = els.customSource.value === "upload";
    const config = { fs: els.custom9p.checked };

    if (isUpload) {
      if (!els.customFile.files[0]) return log("Выберите файл образа", "err");
      const file = els.customFile.files[0];
      const buf = await file.arrayBuffer();
      config[slot] = { buffer: buf };
      selectedProfile = { id: "custom", name: file.name };
    } else {
      const url = els.customUrl.value.trim();
      if (!url) return log("Введите URL образа", "err");
      const buf = await fetchImage(url, "свой образ");
      config[slot] = { buffer: buf };
      selectedProfile = { id: "custom", name: url.split("/").pop() };
    }

    await launch(config);
  } catch (err) {
    log(err.message, "err");
  }
});

/* ============================ Сохранение образа в кэш ============================ */

async function cacheSelectedImage() {
  if (!selectedProfile?.buffer) return log("Нет активного образа для кэширования", "err");
  await idbPut(`img:${selectedProfile.id}`, selectedProfile.buffer);
  log(`Образ «${selectedProfile.name}» закэширован в браузере`, "ok");
  refreshSavedLists();
}

async function refreshSavedLists() {
  const imgKeys = await idbKeys("img:");
  els.savedImages.innerHTML = imgKeys.length ? "" : '<div class="saved-empty">Пока пусто</div>';
  for (const key of imgKeys) {
    const id = key.slice(4);
    const profile = CATALOG.find((p) => p.id === id);
    const row = document.createElement("div");
    row.className = "saved-item";
    row.innerHTML = `<span>${profile?.name || id}</span>`;
    const del = document.createElement("button");
    del.className = "btn";
    del.textContent = "Удалить";
    del.addEventListener("click", async () => {
      await idbDelete(key);
      refreshSavedLists();
    });
    row.appendChild(del);
    els.savedImages.appendChild(row);
  }

  const snapKeys = await idbKeys("snap:");
  els.savedSnaps.innerHTML = snapKeys.length ? "" : '<div class="saved-empty">Пока пусто</div>';
  for (const key of snapKeys) {
    const name = key.slice(5);
    const row = document.createElement("div");
    row.className = "saved-item";
    row.innerHTML = `<span>${name}</span>`;
    const btns = document.createElement("span");
    const dl = document.createElement("button");
    dl.className = "btn";
    dl.textContent = "Скачать";
    dl.addEventListener("click", async () => {
      const state = await idbGet(key);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([state]));
      a.download = `${name}.v86state`;
      a.click();
    });
    const del = document.createElement("button");
    del.className = "btn";
    del.textContent = "Удалить";
    del.addEventListener("click", async () => {
      await idbDelete(key);
      refreshSavedLists();
    });
    btns.appendChild(dl);
    btns.appendChild(del);
    row.appendChild(btns);
    els.savedSnaps.appendChild(row);
  }
}

/* ============================ Инициализация ============================ */

els.cacheImgBtn.addEventListener("click", () => cacheSelectedImage().catch((e) => log(e.message, "err")));
els.osSearch.addEventListener("input", renderCatalog);
renderCatalog();
refreshSavedLists();
setStatus("Выберите ОС и нажмите «Запустить»");
log("WebPC готов. Выберите ОС слева. Готовые к запуску отмечены зелёным «готов».", "ok");
