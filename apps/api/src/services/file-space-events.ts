import type { FileSpaceRevisionEvent } from "../contracts/files.js";

export type FileSpaceEventSubscription = {
  next(timeoutMs: number): Promise<FileSpaceRevisionEvent | null>;
  close(): void;
};

class Subscription implements FileSpaceEventSubscription {
  private latest?: FileSpaceRevisionEvent;
  private closed = false;
  private waiter?: (event: FileSpaceRevisionEvent | null) => void;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly onClose: () => void) {}

  push(event: FileSpaceRevisionEvent): void {
    if (this.closed) return;
    if (this.waiter) {
      this.finishWait(event);
      return;
    }
    if (!this.latest || event.revision >= this.latest.revision) this.latest = event;
  }

  async next(timeoutMs: number): Promise<FileSpaceRevisionEvent | null> {
    if (this.closed) return null;
    if (this.latest) {
      const event = this.latest;
      this.latest = undefined;
      return event;
    }
    if (this.waiter) throw new Error("a file Space event subscription already has a pending read");
    return await new Promise((resolve) => {
      this.waiter = resolve;
      this.timer = setTimeout(() => this.finishWait(null), timeoutMs);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.finishWait(null);
    this.latest = undefined;
    this.onClose();
  }

  private finishWait(event: FileSpaceRevisionEvent | null): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const waiter = this.waiter;
    this.waiter = undefined;
    waiter?.(event);
  }
}

export class FileSpaceEventBroker {
  private readonly subscriptions = new Map<string, Set<Subscription>>();

  subscribe(fileSpaceID: string): FileSpaceEventSubscription {
    const subscription = new Subscription(() => {
      const subscriptions = this.subscriptions.get(fileSpaceID);
      subscriptions?.delete(subscription);
      if (subscriptions?.size === 0) this.subscriptions.delete(fileSpaceID);
    });
    const subscriptions = this.subscriptions.get(fileSpaceID) ?? new Set<Subscription>();
    subscriptions.add(subscription);
    this.subscriptions.set(fileSpaceID, subscriptions);
    return subscription;
  }

  publish(event: FileSpaceRevisionEvent): void {
    for (const subscription of this.subscriptions.get(event.fileSpaceID) ?? []) {
      subscription.push(event);
    }
  }
}
