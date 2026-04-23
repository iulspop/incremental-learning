import {
  canQueueUrl,
  deleteQueueItem,
  getQueueIdentity,
  getQueueItems,
  isPdfUrl,
  markItemDone,
  normalizeQueueUrl,
  recordOpen,
  selectNextItem,
  snoozeItem,
  upsertQueueItem
} from "./storage.js";

const currentPageElement = document.querySelector("#current-page");
const addCurrentPageButton = document.querySelector("#add-current-page");
const queueSummaryElement = document.querySelector("#queue-summary");
const nextItemElement = document.querySelector("#next-item");
const queueListElement = document.querySelector("#queue-list");
const openQueuePageButton = document.querySelector("#open-queue-page");
const openNextButton = document.querySelector("#open-next");
const snoozeNextButton = document.querySelector("#snooze-next");
const doneNextButton = document.querySelector("#done-next");
const deleteNextButton = document.querySelector("#delete-next");

let currentTab = null;
let nextItem = null;

async function init() {
  [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  renderCurrentTab();
  bindEvents();
  await refreshQueue();
}

function bindEvents() {
  addCurrentPageButton.addEventListener("click", handleAddCurrentPage);
  openQueuePageButton.addEventListener("click", handleOpenQueuePage);
  openNextButton.addEventListener("click", handleOpenNext);
  snoozeNextButton.addEventListener("click", handleSnoozeNext);
  doneNextButton.addEventListener("click", handleDoneNext);
  deleteNextButton.addEventListener("click", handleDeleteNext);
  queueListElement.addEventListener("click", handleQueueListClick);
}

function renderCurrentTab() {
  if (!currentTab || !canQueueUrl(currentTab.url)) {
    currentPageElement.innerHTML = '<p class="empty-state">This page cannot be queued.</p>';
    addCurrentPageButton.disabled = true;
    return;
  }

  currentPageElement.innerHTML = `
    <p class="current-page-title">${escapeHtml(currentTab.title || currentTab.url)}</p>
    <p class="meta">${escapeHtml(currentTab.url)}</p>
  `;
}

async function handleAddCurrentPage() {
  if (!currentTab || !canQueueUrl(currentTab.url)) {
    return;
  }

  addCurrentPageButton.disabled = true;
  const url = await getQueueUrlForCurrentTab(currentTab);
  await upsertQueueItem({ url, title: currentTab.title });
  addCurrentPageButton.textContent = "Added";
  await refreshQueue();
}

async function handleOpenQueuePage() {
  await chrome.tabs.create({ url: chrome.runtime.getURL("src/queue.html") });
  window.close();
}

async function handleOpenNext() {
  if (!nextItem) {
    return;
  }

  openNextButton.disabled = true;
  await recordOpen(nextItem.id);
  await chrome.tabs.create({ url: getOpenUrl(nextItem) });
  window.close();
}

async function handleSnoozeNext() {
  if (!nextItem) {
    return;
  }

  await snoozeItem(nextItem.id);
  await refreshQueue();
}

async function handleDoneNext() {
  if (!nextItem) {
    return;
  }

  await markItemDone(nextItem.id);
  await refreshQueue();
}

async function handleDeleteNext() {
  if (!nextItem) {
    return;
  }

  await deleteQueueItem(nextItem.id);
  await refreshQueue();
}

async function handleQueueListClick(event) {
  const deleteButton = event.target.closest("[data-action='delete-item']");
  if (!deleteButton) {
    return;
  }

  const { itemId } = deleteButton.dataset;
  if (!itemId) {
    return;
  }

  await deleteQueueItem(itemId);
  await refreshQueue();
}

async function refreshQueue() {
  const items = await getQueueItems();
  nextItem = selectNextItem(items);
  renderQueueSummary(items);
  renderNextItem(nextItem);
  renderQueueList(items);
  syncAddButtonState(items);
}

function renderQueueSummary(items) {
  const activeItems = items.filter((item) => item.status === "queued");
  const dueItems = activeItems.filter((item) => new Date(item.nextDueAt) <= new Date());
  queueSummaryElement.textContent = `${dueItems.length} due · ${activeItems.length} active`;
}

function renderNextItem(item) {
  if (!item) {
    nextItemElement.innerHTML = '<p class="empty-state">Nothing queued yet.</p>';
    openNextButton.disabled = true;
    snoozeNextButton.disabled = true;
    doneNextButton.disabled = true;
    deleteNextButton.disabled = true;
    return;
  }

  const dueLabel = getDueLabel(item.nextDueAt);
  nextItemElement.innerHTML = `
    <p class="next-item-title">${escapeHtml(item.title)}</p>
    <a class="link" href="${escapeHtml(getOpenUrl(item))}" target="_blank">${escapeHtml(item.domain || item.url)}</a>
    <p class="meta">${dueLabel} · visits ${item.visitCount} · snoozes ${item.snoozeCount}</p>
  `;

  openNextButton.disabled = false;
  snoozeNextButton.disabled = false;
  doneNextButton.disabled = false;
  deleteNextButton.disabled = false;
}

function renderQueueList(items) {
  const activeItems = items
    .filter((item) => item.status === "queued")
    .sort((a, b) => new Date(a.nextDueAt).getTime() - new Date(b.nextDueAt).getTime());

  if (!activeItems.length) {
    queueListElement.className = "queue-list empty-state";
    queueListElement.innerHTML = "<li>No items yet.</li>";
    return;
  }

  queueListElement.className = "queue-list";
  queueListElement.innerHTML = activeItems
    .map(
      (item) => `
        <li class="queue-item">
          <div class="queue-item-row">
            <div>
              <p class="next-item-title">${escapeHtml(item.title)}</p>
              <p class="queue-item-meta">${escapeHtml(item.domain || item.url)} · ${getDueLabel(item.nextDueAt)}</p>
            </div>
            <button class="button button-subtle" type="button" data-action="delete-item" data-item-id="${escapeHtml(item.id)}">
              Delete
            </button>
          </div>
        </li>
      `
    )
    .join("");
}

function syncAddButtonState(items) {
  if (!currentTab || !canQueueUrl(currentTab.url)) {
    return;
  }

  const currentIdentity = getQueueIdentity(currentTab.url);
  const existingItem = items.find((item) => getQueueIdentity(item.url) === currentIdentity && item.status === "queued");
  addCurrentPageButton.disabled = Boolean(existingItem);
  addCurrentPageButton.textContent = existingItem ? "Already queued" : "Add current page";
}

function getOpenUrl(item) {
  if (!isPdfUrl(item.url)) {
    return item.url;
  }

  const readerUrl = new URL(chrome.runtime.getURL("src/reader.html"));
  readerUrl.searchParams.set("url", item.url);
  return readerUrl.toString();
}

async function getQueueUrlForCurrentTab(tab) {
  const currentTimeSeconds = await getYouTubeCurrentTimeSeconds(tab);
  return normalizeQueueUrl(tab.url, { currentTimeSeconds });
}

async function getYouTubeCurrentTimeSeconds(tab) {
  if (!tab?.id || !tab.url) {
    return null;
  }

  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const video = document.querySelector("video");
        if (!video || Number.isNaN(video.currentTime)) {
          return null;
        }

        return Math.floor(video.currentTime);
      }
    });
    return Number.isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

function getDueLabel(nextDueAt) {
  const dueDate = new Date(nextDueAt);
  const delta = dueDate.getTime() - Date.now();

  if (delta <= 0) {
    return "due now";
  }

  const hours = Math.round(delta / (60 * 60 * 1000));
  if (hours < 24) {
    return `due in ${hours}h`;
  }

  const days = Math.round(hours / 24);
  return `due in ${days}d`;
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

init();
