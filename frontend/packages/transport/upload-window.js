// Share bulk write credit across HTTP requests on one authenticated mux.
// Small/control bodies bypass this queue; receipt never implies HTTP execution.
const windows = new WeakMap();

export function uploadWindow(mux) {
  if (!mux.acknowledgedUploads || typeof mux.ping !== 'function') return null;
  let window = windows.get(mux);
  if (!window) {
    window = new UploadWindow(mux);
    windows.set(mux, window);
  }
  return window;
}

export class UploadWindow {
  constructor(mux) {
    this.mux = mux;
    this.tail = Promise.resolve();
    this.bytes = 0;
    this.limit = 65536;
  }

  write(operation, bytes, signal) {
    const pending = this.tail.then(async () => {
      signal.throwIfAborted();
      if (this.bytes >= this.limit) await this.acknowledge(signal);
      signal.throwIfAborted();
      // Reserve before writing: a failed/partial send cannot refund bytes
      // whose delivery is unknown. The next barrier covers them as well.
      this.bytes += bytes;
      await operation();
      if (this.bytes >= this.limit) await this.acknowledge(signal);
    });
    this.tail = pending.catch(() => {});
    return pending;
  }

  async acknowledge(signal) {
    try {
      await this.mux.ping({ signal });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw new Error('Upload connection stopped responding', { cause: error });
    }
    this.bytes = 0;
  }
}
