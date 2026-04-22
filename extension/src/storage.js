const STORAGE_KEY = "queueItems";
const QUEUED_STATUS = "queued";
const DONE_STATUS = "done";
const SHORT_SNOOZE_HOURS = 24;
const OPEN_INTERVAL_HOURS = [0, 72, 168, 336, 720];

function getStorageArea() {
  return chrome.storage.local;
}

export async function getQueueItems() {
  const result = await getStorageArea().get(STORAGE_KEY);
  return Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
}

export async function saveQueueItems(items) {
  await getStorageArea().set({ [STORAGE_KEY]: items });
}

export function createQueueItem({ url, title, now = new Date() }) {
  const timestamp = toIsoString(now);
  return {
    id: crypto.randomUUID(),
    url,
    title: title || url,
    domain: getDomain(url),
    createdAt: timestamp,
    updatedAt: timestamp,
    status: QUEUED_STATUS,
    visitCount: 0,
    lastSeenAt: null,
    nextDueAt: timestamp,
    snoozeCount: 0,
    priority: "normal",
    readerState: null
  };
}

export function canQueueUrl(url) {
  return /^(https?:\/\/|file:\/\/)/.test(url);
}

export function isPdfUrl(url) {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".pdf");
  } catch {
    return false;
  }
}

export function normalizeQueueUrl(url, { currentTimeSeconds } = {}) {
  if (!Number.isFinite(currentTimeSeconds) || currentTimeSeconds < 1) {
    return url;
  }

  try {
    const parsedUrl = new URL(url);
    if (!isYouTubeWatchUrl(parsedUrl)) {
      return url;
    }

    parsedUrl.searchParams.set("t", `${Math.floor(currentTimeSeconds)}s`);
    return parsedUrl.toString();
  } catch {
    return url;
  }
}

export function getQueueIdentity(url) {
  try {
    const parsedUrl = new URL(url);
    if (!isYouTubeWatchUrl(parsedUrl)) {
      return parsedUrl.toString();
    }

    parsedUrl.searchParams.delete("t");
    parsedUrl.searchParams.delete("start");
    return parsedUrl.toString();
  } catch {
    return url;
  }
}

export function selectNextItem(items, now = new Date()) {
  const activeItems = items.filter((item) => item.status === QUEUED_STATUS);
  if (!activeItems.length) {
    return null;
  }

  const dueItems = activeItems.filter((item) => new Date(item.nextDueAt) <= now);
  const candidates = dueItems.length ? dueItems : activeItems;

  return [...candidates].sort(compareQueueItems)[0] ?? null;
}

export function upsertQueueItemInItems(items, page) {
  const nextItems = [...items];
  const queueIdentity = getQueueIdentity(page.url);
  const existingItem = nextItems.find(
    (item) => getQueueIdentity(item.url) === queueIdentity && item.status === QUEUED_STATUS
  );
  const now = page.now ?? new Date();

  if (existingItem) {
    existingItem.url = page.url;
    existingItem.updatedAt = toIsoString(now);
    existingItem.title = page.title || existingItem.title;
    existingItem.domain = getDomain(existingItem.url);
    return nextItems;
  }

  return [createQueueItem(page), ...nextItems];
}

export async function upsertQueueItem(page) {
  const items = await getQueueItems();
  const nextItems = upsertQueueItemInItems(items, page);
  await saveQueueItems(nextItems);
  return nextItems.find((item) => getQueueIdentity(item.url) === getQueueIdentity(page.url) && item.status === QUEUED_STATUS) ?? null;
}

export function updateReaderStateInItems(items, url, readerState, now = new Date()) {
  const queueIdentity = getQueueIdentity(url);

  return items.map((item) => {
    if (getQueueIdentity(item.url) !== queueIdentity || item.status !== QUEUED_STATUS) {
      return item;
    }

    return {
      ...item,
      readerState,
      updatedAt: toIsoString(now)
    };
  });
}

export async function updateReaderState(url, readerState, now = new Date()) {
  const items = await getQueueItems();
  const nextItems = updateReaderStateInItems(items, url, readerState, now);
  await saveQueueItems(nextItems);
  return nextItems.find((item) => getQueueIdentity(item.url) === getQueueIdentity(url) && item.status === QUEUED_STATUS) ?? null;
}

export async function getQueueItem(url) {
  const items = await getQueueItems();
  return items.find((item) => getQueueIdentity(item.url) === getQueueIdentity(url) && item.status === QUEUED_STATUS) ?? null;
}

export function applyDoneToItems(items, itemId, now = new Date()) {
  return items.map((item) => {
    if (item.id !== itemId) {
      return item;
    }

    return {
      ...item,
      status: DONE_STATUS,
      updatedAt: toIsoString(now)
    };
  });
}

export async function markItemDone(itemId) {
  const items = await getQueueItems();
  const nextItems = applyDoneToItems(items, itemId);
  await saveQueueItems(nextItems);
  return nextItems.find((item) => item.id === itemId) ?? null;
}

export function removeItemFromItems(items, itemId) {
  return items.filter((item) => item.id !== itemId);
}

export async function deleteQueueItem(itemId) {
  const items = await getQueueItems();
  const deletedItem = items.find((item) => item.id === itemId) ?? null;
  const nextItems = removeItemFromItems(items, itemId);
  await saveQueueItems(nextItems);
  return deletedItem;
}

export function applySnoozeToItems(items, itemId, now = new Date()) {
  return items.map((item) => {
    if (item.id !== itemId) {
      return item;
    }

    return {
      ...item,
      snoozeCount: item.snoozeCount + 1,
      updatedAt: toIsoString(now),
      nextDueAt: toIsoString(addHours(now, SHORT_SNOOZE_HOURS))
    };
  });
}

export async function snoozeItem(itemId, now = new Date()) {
  const items = await getQueueItems();
  const nextItems = applySnoozeToItems(items, itemId, now);
  await saveQueueItems(nextItems);
  return nextItems.find((item) => item.id === itemId) ?? null;
}

export function applyOpenToItems(items, itemId, now = new Date()) {
  return items.map((item) => {
    if (item.id !== itemId) {
      return item;
    }

    const visitCount = item.visitCount + 1;
    return {
      ...item,
      visitCount,
      lastSeenAt: toIsoString(now),
      updatedAt: toIsoString(now),
      nextDueAt: toIsoString(addHours(now, getOpenIntervalHours(visitCount)))
    };
  });
}

export async function recordOpen(itemId, now = new Date()) {
  const items = await getQueueItems();
  const nextItems = applyOpenToItems(items, itemId, now);
  await saveQueueItems(nextItems);
  return nextItems.find((item) => item.id === itemId) ?? null;
}

function compareQueueItems(a, b) {
  const dueDifference = new Date(a.nextDueAt).getTime() - new Date(b.nextDueAt).getTime();
  if (dueDifference !== 0) {
    return dueDifference;
  }

  const seenA = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
  const seenB = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
  if (seenA !== seenB) {
    return seenA - seenB;
  }

  if (a.domain !== b.domain) {
    return a.domain.localeCompare(b.domain);
  }

  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
}

function getOpenIntervalHours(visitCount) {
  return OPEN_INTERVAL_HOURS[Math.min(visitCount, OPEN_INTERVAL_HOURS.length - 1)];
}

function addHours(date, hours) {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isYouTubeWatchUrl(url) {
  return ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname) && url.pathname === "/watch";
}

function getDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
