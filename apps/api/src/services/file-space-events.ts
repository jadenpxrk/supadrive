import { randomUUID } from "node:crypto";
import { Client } from "pg";

import type { FileSpaceEvent, FileSpaceKeyRevokedEvent, FileSpaceRevisionEvent } from "../contracts/files.js";
import type { Queryable } from "../db/postgres.js";

const EVENTS_CHANNEL = "supadrive_file_space_events";

export type FileSpaceEventSubscription = {
  next(timeoutMs: number): Promise<FileSpaceEvent | null>;
  close(): void;
};

export function isKeyRevokedEvent(event: FileSpaceEvent): event is FileSpaceKeyRevokedEvent {
  return "type" in event && event.type === "key_revoked";
}

class Subscription implements FileSpaceEventSubscription {
  private latest?: FileSpaceRevisionEvent;
  private readonly controls: FileSpaceKeyRevokedEvent[] = [];
  private closed = false;
  private waiter?: (event: FileSpaceEvent | null) => void;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly onClose: () => void) {}

  push(event: FileSpaceEvent): void {
    if (this.closed) return;
    if (this.waiter) {
      this.finishWait(event);
      return;
    }
    if (isKeyRevokedEvent(event)) {
      this.controls.push(event);
      return;
    }
    if (!this.latest || event.revision >= this.latest.revision) this.latest = event;
  }

  async next(timeoutMs: number): Promise<FileSpaceEvent | null> {
    if (this.closed) return null;
    const control = this.controls.shift();
    if (control) return control;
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
    this.controls.length = 0;
    this.onClose();
  }

  private finishWait(event: FileSpaceEvent | null): void {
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

  publish(event: FileSpaceEvent): void {
    for (const subscription of this.subscriptions.get(event.fileSpaceID) ?? []) {
      subscription.push(event);
    }
  }

  async close(): Promise<void> {}
}

type NotifyPayload = {
  instanceID: string;
  event: FileSpaceEvent;
};

export class PostgresFileSpaceEventBroker extends FileSpaceEventBroker {
  private readonly instanceID = randomUUID();
  private listenerClient?: Client;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private connecting?: Promise<void>;
  private closed = false;

  constructor(
    private readonly connectionString: string,
    private readonly notifyQuery: Queryable,
  ) {
    super();
  }

  async start(): Promise<void> {
    if (this.closed || this.listenerClient) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.connectListener().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  override subscribe(fileSpaceID: string): FileSpaceEventSubscription {
    if (!this.closed && !this.listenerClient && !this.connecting) {
      void this.start().catch((error) => {
        console.error("postgres event listener failed to start", error);
      });
    }
    return super.subscribe(fileSpaceID);
  }

  override publish(event: FileSpaceEvent): void {
    super.publish(event);
    if (this.closed) return;
    const payload: NotifyPayload = { instanceID: this.instanceID, event };
    void this.notifyQuery
      .query("SELECT pg_notify($1, $2)", [EVENTS_CHANNEL, JSON.stringify(payload)])
      .catch((error) => {
        console.error("postgres event notify failed", error);
      });
  }

  override async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const client = this.listenerClient;
    this.listenerClient = undefined;
    if (client) {
      await client.end().catch(() => {});
    }
  }

  private async connectListener(): Promise<void> {
    const client = new Client({ connectionString: this.connectionString });
    client.on("notification", (message) => {
      if (message.channel !== EVENTS_CHANNEL || !message.payload) return;
      try {
        const parsed = JSON.parse(message.payload) as NotifyPayload;
        if (!parsed || parsed.instanceID === this.instanceID || !parsed.event) return;
        super.publish(parsed.event);
      } catch (error) {
        console.error("postgres event notification parse failed", error);
      }
    });
    const handleDisconnect = () => {
      if (this.listenerClient === client) {
        this.listenerClient = undefined;
      }
      void client.end().catch(() => {});
      this.scheduleReconnect();
    };
    client.on("error", (error) => {
      if (!this.closed) console.error("postgres event listener error", error);
      handleDisconnect();
    });
    client.on("end", handleDisconnect);
    try {
      await client.connect();
      await client.query(`LISTEN ${EVENTS_CHANNEL}`);
      if (this.closed) {
        await client.end().catch(() => {});
        return;
      }
      this.listenerClient = client;
    } catch (error) {
      await client.end().catch(() => {});
      this.scheduleReconnect();
      throw error;
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.closed) return;
      void this.start().catch((error) => {
        console.error("postgres event listener reconnect failed", error);
      });
    }, 1_000);
    this.reconnectTimer.unref();
  }
}
