import { describe, expect, it } from "vitest";

import {
  applyDoneToItems,
  applyOpenToItems,
  applySnoozeToItems,
  canQueueUrl,
  createQueueItem,
  getQueueIdentity,
  isPdfUrl,
  normalizeQueueUrl,
  removeItemFromItems,
  selectNextItem,
  updateReaderStateInItems,
  upsertQueueItemInItems
} from "../src/storage.js";

describe("queue scheduling", () => {
  it("allows queueing both web pages and local files", () => {
    expect(canQueueUrl("https://example.com/article")).toBe(true);
    expect(canQueueUrl("file:///Users/iulspop/Downloads/Advice%20on%20Upskilling.pdf")).toBe(true);
    expect(canQueueUrl("chrome://extensions")).toBe(false);
  });

  it("detects pdf urls", () => {
    expect(isPdfUrl("https://example.com/paper.pdf")).toBe(true);
    expect(isPdfUrl("file:///Users/iulspop/Downloads/paper.pdf")).toBe(true);
    expect(isPdfUrl("https://example.com/article")).toBe(false);
  });

  it("adds the current timestamp when queueing a YouTube watch url", () => {
    expect(
      normalizeQueueUrl("https://www.youtube.com/watch?v=abc123", {
        currentTimeSeconds: 95
      })
    ).toBe("https://www.youtube.com/watch?v=abc123&t=95s");
  });

  it("replaces an existing YouTube timestamp with the current one", () => {
    expect(
      normalizeQueueUrl("https://www.youtube.com/watch?v=abc123&t=12s", {
        currentTimeSeconds: 95
      })
    ).toBe("https://www.youtube.com/watch?v=abc123&t=95s");
  });

  it("treats YouTube watch urls with different timestamps as the same queue identity", () => {
    expect(getQueueIdentity("https://www.youtube.com/watch?v=abc123&t=12s")).toBe(
      "https://www.youtube.com/watch?v=abc123"
    );
    expect(getQueueIdentity("https://www.youtube.com/watch?v=abc123&start=25")).toBe(
      "https://www.youtube.com/watch?v=abc123"
    );
  });

  it("leaves non-YouTube urls unchanged", () => {
    expect(normalizeQueueUrl("https://example.com/article", { currentTimeSeconds: 95 })).toBe(
      "https://example.com/article"
    );
  });

  it("returns null when there are no active items", () => {
    expect(selectNextItem([])).toBeNull();
  });

  it("prefers due items over future items", () => {
    const now = new Date("2026-04-22T12:00:00.000Z");
    const dueItem = createQueueItem({
      url: "https://example.com/due",
      title: "Due item",
      now
    });
    const futureItem = createQueueItem({
      url: "https://example.com/future",
      title: "Future item",
      now
    });
    futureItem.nextDueAt = "2026-04-24T12:00:00.000Z";

    expect(selectNextItem([futureItem, dueItem], now)?.id).toBe(dueItem.id);
  });

  it("interleaves by preferring the least recently seen due item", () => {
    const now = new Date("2026-04-22T12:00:00.000Z");
    const first = createQueueItem({ url: "https://a.com/1", title: "A1", now });
    const second = createQueueItem({ url: "https://b.com/1", title: "B1", now });
    first.lastSeenAt = "2026-04-22T11:00:00.000Z";
    second.lastSeenAt = "2026-04-20T11:00:00.000Z";

    expect(selectNextItem([first, second], now)?.id).toBe(second.id);
  });
});

describe("queue mutations", () => {
  it("adds a new queued item when the url is not present", () => {
    const now = new Date("2026-04-22T12:00:00.000Z");
    const items = upsertQueueItemInItems([], {
      url: "https://example.com/new",
      title: "New",
      now
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      url: "https://example.com/new",
      title: "New",
      status: "queued"
    });
  });

  it("updates an existing queued item instead of duplicating it", () => {
    const existing = createQueueItem({
      url: "https://example.com/page",
      title: "Old title",
      now: new Date("2026-04-20T12:00:00.000Z")
    });

    const items = upsertQueueItemInItems([existing], {
      url: "https://example.com/page",
      title: "New title",
      now: new Date("2026-04-22T12:00:00.000Z")
    });

    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("New title");
    expect(items[0].updatedAt).toBe("2026-04-22T12:00:00.000Z");
  });

  it("updates the timestamp on an existing queued YouTube video instead of duplicating it", () => {
    const existing = createQueueItem({
      url: "https://www.youtube.com/watch?v=abc123&t=12s",
      title: "Video",
      now: new Date("2026-04-20T12:00:00.000Z")
    });

    const items = upsertQueueItemInItems([existing], {
      url: "https://www.youtube.com/watch?v=abc123&t=95s",
      title: "Video",
      now: new Date("2026-04-22T12:00:00.000Z")
    });

    expect(items).toHaveLength(1);
    expect(items[0].url).toBe("https://www.youtube.com/watch?v=abc123&t=95s");
    expect(items[0].updatedAt).toBe("2026-04-22T12:00:00.000Z");
  });

  it("removes a queued item completely", () => {
    const first = createQueueItem({ url: "https://example.com/1", title: "One" });
    const second = createQueueItem({ url: "https://example.com/2", title: "Two" });

    const items = removeItemFromItems([first, second], first.id);

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(second.id);
  });

  it("persists reader state on a queued pdf item", () => {
    const now = new Date("2026-04-22T12:00:00.000Z");
    const item = createQueueItem({ url: "file:///Users/iulspop/Downloads/paper.pdf", title: "Paper", now });

    const items = updateReaderStateInItems(
      [item],
      "file:///Users/iulspop/Downloads/paper.pdf",
      {
        page: 17,
        pageOffsetTop: 240,
        scrollTop: 8200,
        zoom: 1.4,
        updatedAt: "2026-04-22T12:05:00.000Z"
      },
      new Date("2026-04-22T12:05:00.000Z")
    );

    expect(items[0].readerState).toMatchObject({
      page: 17,
      pageOffsetTop: 240,
      scrollTop: 8200,
      zoom: 1.4
    });
    expect(items[0].updatedAt).toBe("2026-04-22T12:05:00.000Z");
  });

  it("marks an item done and removes it from active rotation", () => {
    const now = new Date("2026-04-22T12:00:00.000Z");
    const item = createQueueItem({ url: "https://example.com/page", title: "Page", now });

    const items = applyDoneToItems([item], item.id, now);

    expect(items[0].status).toBe("done");
    expect(selectNextItem(items, now)).toBeNull();
  });

  it("snoozes an item by moving it 24 hours ahead", () => {
    const now = new Date("2026-04-22T12:00:00.000Z");
    const item = createQueueItem({ url: "https://example.com/page", title: "Page", now });

    const items = applySnoozeToItems([item], item.id, now);

    expect(items[0].snoozeCount).toBe(1);
    expect(items[0].nextDueAt).toBe("2026-04-23T12:00:00.000Z");
  });

  it("records an open and schedules the next review further out", () => {
    const now = new Date("2026-04-22T12:00:00.000Z");
    const item = createQueueItem({ url: "https://example.com/page", title: "Page", now });

    const firstOpen = applyOpenToItems([item], item.id, now);
    expect(firstOpen[0].visitCount).toBe(1);
    expect(firstOpen[0].nextDueAt).toBe("2026-04-25T12:00:00.000Z");

    const secondOpen = applyOpenToItems(firstOpen, item.id, now);
    expect(secondOpen[0].visitCount).toBe(2);
    expect(secondOpen[0].nextDueAt).toBe("2026-04-29T12:00:00.000Z");
  });
});
