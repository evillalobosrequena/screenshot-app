(() => {
  "use strict";

  const DB_NAME = "screenshot-app-db";
  const DB_VERSION = 1;
  const STORE_NAME = "images";
  const RECORD_KEY = "current"; // single fixed key -> enforces single-item storage

  let dbPromise = null;
  let currentObjectUrl = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }

  async function saveImage(blob) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(blob, RECORD_KEY); // overwrite: same key replaces previous entry

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function loadImage() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(RECORD_KEY);

      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  // UI elements
  const viewerMode = document.getElementById("viewer-mode");
  const uploadMode = document.getElementById("upload-mode");
  const storedImage = document.getElementById("stored-image");
  const fileInput = document.getElementById("file-input");
  const replaceBtn = document.getElementById("replace-btn");

  // Zoom and pan
  const MAX_SCALE = 8;
  const DOUBLE_TAP_SCALE = 2.5;
  const imageWrap = document.querySelector(".image-wrap");
  const pointers = new Map();
  let scale = 1;
  let panX = 0;
  let panY = 0;
  let tapStart = null;
  let lastTap = null;

  function applyTransform() {
    // Keep the image from being dragged past its own edges
    const maxX = Math.max(0, (storedImage.offsetWidth * scale - imageWrap.clientWidth) / 2);
    const maxY = Math.max(0, (storedImage.offsetHeight * scale - imageWrap.clientHeight) / 2);
    panX = Math.min(maxX, Math.max(-maxX, panX));
    panY = Math.min(maxY, Math.max(-maxY, panY));
    storedImage.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
  }

  function resetZoom() {
    scale = 1;
    panX = 0;
    panY = 0;
    applyTransform();
  }

  // Screen coordinates relative to the centre of the image area
  function fromCentre(x, y) {
    const rect = imageWrap.getBoundingClientRect();
    return { x: x - rect.left - rect.width / 2, y: y - rect.top - rect.height / 2 };
  }

  function zoomAt(point, nextScale) {
    const clamped = Math.min(MAX_SCALE, Math.max(1, nextScale));
    const ratio = clamped / scale;
    panX = point.x - (point.x - panX) * ratio;
    panY = point.y - (point.y - panY) * ratio;
    scale = clamped;
  }

  function pinchState() {
    const [a, b] = [...pointers.values()];
    return {
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      centre: fromCentre((a.x + b.x) / 2, (a.y + b.y) / 2)
    };
  }

  imageWrap.addEventListener("pointerdown", (event) => {
    imageWrap.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    tapStart = pointers.size === 1 ? { x: event.clientX, y: event.clientY } : null;
  });

  imageWrap.addEventListener("pointermove", (event) => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const before = pointers.size === 2 ? pinchState() : null;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (before) {
      const after = pinchState();
      if (before.distance > 0) zoomAt(before.centre, scale * (after.distance / before.distance));
      panX += after.centre.x - before.centre.x;
      panY += after.centre.y - before.centre.y;
    } else if (pointers.size === 1) {
      panX += event.clientX - previous.x;
      panY += event.clientY - previous.y;
    }
    applyTransform();
  });

  function endPointer(event) {
    pointers.delete(event.pointerId);
    if (event.type !== "pointerup" || !tapStart) return;

    const isTap = Math.hypot(event.clientX - tapStart.x, event.clientY - tapStart.y) < 10;
    tapStart = null;
    if (!isTap) {
      lastTap = null;
      return;
    }

    const isDoubleTap =
      lastTap &&
      event.timeStamp - lastTap.time < 300 &&
      Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 30;

    if (isDoubleTap) {
      if (scale > 1) {
        resetZoom();
      } else {
        zoomAt(fromCentre(event.clientX, event.clientY), DOUBLE_TAP_SCALE);
        applyTransform();
      }
      lastTap = null;
    } else {
      lastTap = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    }
  }

  imageWrap.addEventListener("pointerup", endPointer);
  imageWrap.addEventListener("pointercancel", endPointer);

  // Mouse wheel / trackpad zoom on desktop
  imageWrap.addEventListener("wheel", (event) => {
    event.preventDefault();
    zoomAt(fromCentre(event.clientX, event.clientY), scale * Math.exp(-event.deltaY * 0.002));
    applyTransform();
  }, { passive: false });

  window.addEventListener("resize", resetZoom);

  function showViewer(blob) {
    resetZoom();
    if (currentObjectUrl) {
      URL.revokeObjectURL(currentObjectUrl);
    }
    currentObjectUrl = URL.createObjectURL(blob);
    storedImage.src = currentObjectUrl;

    viewerMode.classList.remove("hidden");
    uploadMode.classList.add("hidden");
  }

  function showUpload() {
    viewerMode.classList.add("hidden");
    uploadMode.classList.remove("hidden");
  }

  async function handleFileSelected(file) {
    if (!file || !file.type.startsWith("image/")) return;
    await saveImage(file);
    showViewer(file);
    fileInput.value = "";
  }

  fileInput.addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    handleFileSelected(file);
  });

  replaceBtn.addEventListener("click", () => {
    showUpload();
  });

  async function init() {
    try {
      const blob = await loadImage();
      if (blob) {
        showViewer(blob);
      } else {
        showUpload();
      }
    } catch (err) {
      console.error("Failed to load stored image:", err);
      showUpload();
    }
  }

  init();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch((err) => {
        console.error("Service worker registration failed:", err);
      });
    });
  }
})();
