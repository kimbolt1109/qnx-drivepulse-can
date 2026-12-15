type Listener = (event: { readonly data?: string }) => void;

/**
 * A scriptable stand-in for the browser's `EventSource`, which jsdom does not
 * ship. `script` runs in a microtask after construction so a test can play a
 * whole stream (open, telemetry frames, error) without timers or sockets.
 */
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static script: (source: FakeEventSource) => void = () => undefined;

  closed = false;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
    queueMicrotask(() => {
      if (!this.closed) {
        FakeEventSource.script(this);
      }
    });
  }

  static reset(): void {
    FakeEventSource.instances = [];
    FakeEventSource.script = () => undefined;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, data?: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data });
    }
  }
}
