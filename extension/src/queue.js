import { deleteQueueItem, getQueueItems, isPdfUrl, recordOpen } from "./storage.js";

const queueSummaryElement = document.querySelector("#queue-summary");
const queueTableBodyElement = document.querySelector("#queue-table-body");

init();

async function init() {
  bindEvents();
  await refreshQueue();
}

function bindEvents() {
  queueTableBodyElement.addEventListener("click", handleTableClick);
}

async function handleTableClick(event) {
  const deleteButton = event.target.closest("[data-action='delete-item']");
  if (deleteButton) {
    event.stopPropagation();
    await deleteQueueItem(deleteButton.dataset.itemId);
    await refreshQueue();
    return;
  }

  const openButton = event.target.closest("[data-action='open-item']");
  if (openButton) {
    event.stopPropagation();
    await openQueueItemById(openButton.dataset.itemId);
    return;
  }

  const row = event.target.closest("[data-item-id]");
  if (!row) {
    return;
  }

  await openQueueItemById(row.dataset.itemId);
}

async function refreshQueue() {
  const items = await getQueueItems();
  const activeItems = items
    .filter((item) => item.status === "queued")
    .sort((a, b) => new Date(a.nextDueAt).getTime() - new Date(b.nextDueAt).getTime());

  renderQueueSummary(activeItems);
  renderQueueTable(activeItems);
}

function renderQueueSummary(items) {
  const dueCount = items.filter((item) => new Date(item.nextDueAt) <= new Date()).length;
  queueSummaryElement.textContent = `${dueCount} due · ${items.length} active`;
}

function renderQueueTable(items) {
  if (!items.length) {
    queueTableBodyElement.innerHTML = `
      <tr>
        <td colspan="6" class="empty-state">No items yet.</td>
      </tr>
    `;
    return;
  }

  queueTableBodyElement.innerHTML = items
    .map(
      (item) => `
        <tr data-item-id="${escapeHtml(item.id)}">
          <td>${escapeHtml(getDueLabel(item.nextDueAt))}</td>
          <td class="title-cell">${escapeHtml(item.title)}</td>
          <td class="source-cell">${escapeHtml(item.domain || item.url)}</td>
          <td>${item.visitCount}</td>
          <td>${item.snoozeCount}</td>
          <td>
            <div class="button-row">
              <button class="button" type="button" data-action="open-item" data-item-id="${escapeHtml(item.id)}">Open</button>
              <button class="button button-danger" type="button" data-action="delete-item" data-item-id="${escapeHtml(item.id)}">Delete</button>
            </div>
          </td>
        </tr>
      `
    )
    .join("");
}

async function openQueueItemById(itemId) {
  if (!itemId) {
    return;
  }

  const items = await getQueueItems();
  const item = items.find((entry) => entry.id === itemId && entry.status === "queued");
  if (!item) {
    return;
  }

  await recordOpen(item.id);
  await chrome.tabs.create({ url: getOpenUrl(item) });
}

function getOpenUrl(item) {
  if (!isPdfUrl(item.url)) {
    return item.url;
  }

  const readerUrl = new URL(chrome.runtime.getURL("src/reader.html"));
  readerUrl.searchParams.set("url", item.url);
  return readerUrl.toString();
}

function getDueLabel(nextDueAt) {
  const dueDate = new Date(nextDueAt);
  const delta = dueDate.getTime() - Date.now();

  if (delta <= 0) {
    return "due now";
  }

  const hours = Math.round(delta / (60 * 60 * 1000));
  if (hours < 24) {
    return `in ${hours}h`;
  }

  const days = Math.round(hours / 24);
  return `in ${days}d`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
