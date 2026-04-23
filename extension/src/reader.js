import * as pdfjsLib from "../node_modules/pdfjs-dist/build/pdf.mjs";
import { getQueueIdentity, getQueueItem, updateReaderState } from "./storage.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("node_modules/pdfjs-dist/build/pdf.worker.mjs");

const DEFAULT_SCALE = 1.2;
const MIN_SCALE = 0.75;
const MAX_SCALE = 4;
const SCALE_STEP = 0.2;
const READER_STATE_STORAGE_KEY_PREFIX = "readerState:";
const TOOLBAR_PREFERENCE_STORAGE_KEY = "readerToolbarPinnedHidden";

const toolbarHitAreaElement = document.querySelector("#toolbar-hit-area");
const readerToolbarElement = document.querySelector("#reader-toolbar");
const toggleToolbarButton = document.querySelector("#toggle-toolbar");
const toggleFullscreenButton = document.querySelector("#toggle-fullscreen");
const documentTitleElement = document.querySelector("#document-title");
const documentMetaElement = document.querySelector("#document-meta");
const readerStatusElement = document.querySelector("#reader-status");
const pdfContainerElement = document.querySelector("#pdf-container");
const zoomOutButton = document.querySelector("#zoom-out");
const zoomInButton = document.querySelector("#zoom-in");
const openOriginalButton = document.querySelector("#open-original");

const params = new URLSearchParams(window.location.search);
const pdfUrl = params.get("url");

let pdfDocument = null;
let scale = DEFAULT_SCALE;
let saveTimer = null;
let restoredReaderState = null;
let isToolbarPinnedHidden = false;

init();

async function init() {
  if (!pdfUrl) {
    renderError("Missing PDF URL.");
    return;
  }

  bindEvents();

  try {
    const queueItem = await getQueueItem(pdfUrl);
    restoredReaderState = readCachedReaderState() ?? queueItem?.readerState ?? null;
    scale = clampScale(restoredReaderState?.zoom ?? DEFAULT_SCALE);
    isToolbarPinnedHidden = readToolbarPinnedHiddenPreference();
    renderDocumentMeta(pdfUrl, queueItem?.title);
    setToolbarHidden(isToolbarPinnedHidden);
    syncFullscreenButtonLabel();
    await loadPdf(pdfUrl);
  } catch (error) {
    renderError(error?.message || "Unable to load PDF.");
  }
}

function bindEvents() {
  toggleToolbarButton.addEventListener("click", hideToolbar);
  toolbarHitAreaElement.addEventListener("mouseenter", showToolbarOnHover);
  readerToolbarElement.addEventListener("mouseleave", hideToolbarOnLeave);
  toggleFullscreenButton.addEventListener("click", handleFullscreenToggle);
  zoomOutButton.addEventListener("click", () => handleZoomChange(-SCALE_STEP));
  zoomInButton.addEventListener("click", () => handleZoomChange(SCALE_STEP));
  openOriginalButton.addEventListener("click", () => {
    chrome.tabs.create({ url: pdfUrl });
  });
  document.addEventListener("fullscreenchange", syncFullscreenButtonLabel);
  window.addEventListener("scroll", handleViewportChange, { passive: true });
  window.addEventListener("beforeunload", persistReaderState);
  window.addEventListener("pagehide", persistReaderState);
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

async function loadPdf(url) {
  setStatus("Loading PDF…");
  pdfDocument = await pdfjsLib.getDocument(url).promise;
  pdfContainerElement.hidden = false;
  await renderAllPages();
  setStatus("");
}

async function renderAllPages() {
  const targetPageNumber = clampPage(restoredReaderState?.page ?? 1);
  const pageElements = [];

  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
    const existingPageElement = getPageElement(pageNumber);
    const pageElement = existingPageElement ?? document.createElement("article");
    pageElement.className = "pdf-page";
    pageElement.dataset.pageNumber = String(pageNumber);

    const labelElement = pageElement.querySelector(".page-label") ?? document.createElement("p");
    labelElement.className = "page-label";
    labelElement.textContent = `Page ${pageNumber} of ${pdfDocument.numPages}`;

    const canvas = pageElement.querySelector(".page-canvas") ?? document.createElement("canvas");
    canvas.className = "page-canvas";

    if (!existingPageElement) {
      pageElement.append(labelElement, canvas);
      pdfContainerElement.append(pageElement);
    }

    pageElements.push({ pageNumber, canvas });
  }

  const prioritizedPageElements = [
    ...pageElements.filter(({ pageNumber }) => pageNumber === targetPageNumber),
    ...pageElements.filter(({ pageNumber }) => pageNumber !== targetPageNumber)
  ];

  let didRestoreInitialPosition = false;

  for (const { pageNumber, canvas } of prioritizedPageElements) {
    const page = await pdfDocument.getPage(pageNumber);
    const viewport = page.getViewport({ scale });

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    const context = canvas.getContext("2d");
    await page.render({ canvasContext: context, viewport }).promise;

    if (!didRestoreInitialPosition && pageNumber === targetPageNumber) {
      restoreReaderState();
      didRestoreInitialPosition = true;
      setStatus(`Loading page ${targetPageNumber}…`);
    }
  }

  if (!didRestoreInitialPosition) {
    restoreReaderState();
  }
}

async function handleZoomChange(delta) {
  if (!pdfDocument) {
    return;
  }

  const nextScale = clampScale(scale + delta);
  if (nextScale === scale) {
    return;
  }

  const currentState = getReaderState();
  scale = nextScale;
  restoredReaderState = {
    ...currentState,
    zoom: scale
  };
  setStatus("Updating zoom…");
  await renderAllPages();
  scheduleReaderStateSave();
  setStatus("");
}

function restoreReaderState() {
  if (!restoredReaderState) {
    return;
  }

  const pageNumber = clampPage(restoredReaderState.page ?? 1);
  const pageElement = getPageElement(pageNumber);
  if (!pageElement) {
    return;
  }

  const pageOffsetTop = Number.isFinite(restoredReaderState.pageOffsetRatio)
    ? pageElement.offsetHeight * restoredReaderState.pageOffsetRatio
    : restoredReaderState.pageOffsetTop ?? 0;
  const top = pageElement.offsetTop + pageOffsetTop;
  window.scrollTo({ top, behavior: "auto" });
}

function handleViewportChange() {
  updateMetaWithProgress();
  scheduleReaderStateSave();
}

function setToolbarHidden(isHidden) {
  readerToolbarElement.classList.toggle("is-hidden", isHidden);
  toolbarHitAreaElement.hidden = !isToolbarPinnedHidden;
}

function hideToolbar() {
  isToolbarPinnedHidden = true;
  writeToolbarPinnedHiddenPreference(true);
  setToolbarHidden(true);
}

function showToolbarOnHover() {
  if (!isToolbarPinnedHidden) {
    return;
  }

  setToolbarHidden(false);
}

function hideToolbarOnLeave(event) {
  if (!isToolbarPinnedHidden) {
    return;
  }

  const nextTarget = event.relatedTarget;
  if (nextTarget && readerToolbarElement.contains(nextTarget)) {
    return;
  }

  setToolbarHidden(true);
}

async function handleFullscreenToggle() {
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }

  await document.documentElement.requestFullscreen();
}

function syncFullscreenButtonLabel() {
  toggleFullscreenButton.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
}

function handleVisibilityChange() {
  if (document.visibilityState === "hidden") {
    persistReaderState();
  }
}

function scheduleReaderStateSave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    persistReaderState();
  }, 250);
}

function persistReaderState() {
  if (!pdfDocument || !pdfUrl) {
    return;
  }

  const readerState = getReaderState();
  restoredReaderState = readerState;
  cacheReaderState(readerState);
  void updateReaderState(pdfUrl, readerState);
}

function getReaderState() {
  const currentPageElement = getCurrentPageElement();
  const pageNumber = Number(currentPageElement?.dataset.pageNumber ?? 1);
  const pageOffsetTop = Math.max(0, window.scrollY - (currentPageElement?.offsetTop ?? 0));

  return {
    page: pageNumber,
    pageOffsetTop,
    pageOffsetRatio: currentPageElement ? pageOffsetTop / Math.max(currentPageElement.offsetHeight, 1) : 0,
    scrollTop: window.scrollY,
    zoom: scale,
    updatedAt: new Date().toISOString()
  };
}

function getCurrentPageElement() {
  const pageElements = Array.from(document.querySelectorAll(".pdf-page"));
  const viewportMidpoint = window.scrollY + window.innerHeight * 0.35;

  return (
    pageElements.find((element, index) => {
      const nextElement = pageElements[index + 1];
      const top = element.offsetTop;
      const bottom = nextElement ? nextElement.offsetTop : top + element.offsetHeight;
      return viewportMidpoint >= top && viewportMidpoint < bottom;
    }) ?? pageElements[0] ?? null
  );
}

function getPageElement(pageNumber) {
  return document.querySelector(`.pdf-page[data-page-number="${pageNumber}"]`);
}

function updateMetaWithProgress() {
  if (!pdfDocument) {
    return;
  }

  const { page, zoom } = getReaderState();
  documentMetaElement.textContent = `Page ${page} of ${pdfDocument.numPages} · ${Math.round(zoom * 100)}%`;
}

function getReaderStateStorageKey() {
  return `${READER_STATE_STORAGE_KEY_PREFIX}${getQueueIdentity(pdfUrl ?? "")}`;
}

function readToolbarPinnedHiddenPreference() {
  try {
    return window.localStorage.getItem(TOOLBAR_PREFERENCE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function writeToolbarPinnedHiddenPreference(isHidden) {
  try {
    window.localStorage.setItem(TOOLBAR_PREFERENCE_STORAGE_KEY, String(isHidden));
  } catch {
    // Ignore localStorage write failures.
  }
}

function readCachedReaderState() {
  try {
    const rawValue = window.localStorage.getItem(getReaderStateStorageKey());
    return rawValue ? JSON.parse(rawValue) : null;
  } catch {
    return null;
  }
}

function cacheReaderState(readerState) {
  try {
    window.localStorage.setItem(getReaderStateStorageKey(), JSON.stringify(readerState));
  } catch {
    // Ignore localStorage write failures.
  }
}

function renderDocumentMeta(url, title) {
  documentTitleElement.textContent = title || decodeURIComponent(url.split("/").pop() || url);
  documentMetaElement.textContent = decodeURIComponent(url);
}

function renderError(message) {
  documentTitleElement.textContent = "PDF reader";
  documentMetaElement.textContent = "";
  setStatus(message);
}

function setStatus(message) {
  readerStatusElement.textContent = message;
  readerStatusElement.hidden = !message;
}

function clampScale(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value) || DEFAULT_SCALE));
}

function clampPage(value) {
  return Math.min(pdfDocument?.numPages ?? 1, Math.max(1, Number(value) || 1));
}
