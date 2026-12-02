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
    this.written = 0;
    this.received = 0;
    this.marked = 0;
    this.limit = 262144;
    this.interval = 65536;
    this.receipts = new Set();
    this.failures = new WeakMap();
    // Aggregate counters only: no request identity, headers, payload or timers.
    this.stats = mux._uploadWindowStats = {
      limitBytes: this.limit, intervalBytes: this.interval,
      writes: 0, reservedBytes: 0, peakDebtBytes: 0,
      capacityWaits: 0, capacityWaitMs: 0,
      slotWaits: 0, slotWaitMs: 0, operationMs: 0,
      finishMs: 0, receiptStarts: 0, peakReceipts: 0,
    };
  }

  get bytes() { return this.written - this.received; }

  check(signal) {
    signal.throwIfAborted();
    const error = this.failures.get(signal);
    if (error) throw error;
  }

  enqueue(operation) {
    const pending = this.tail.then(operation);
    this.tail = pending.catch(() => {});
    return pending;
  }

  async waitForReceipt(signal, kind) {
    const started = performance.now();
    this.stats[kind + 'Waits']++;
    let abort;
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    try {
      await Promise.race([
        ...[...this.receipts].map(receipt => receipt.done), cancelled,
      ]);
    } finally {
      signal.removeEventListener('abort', abort);
      this.stats[kind + 'WaitMs'] += Math.max(0, performance.now() - started);
    }
    this.check(signal);
  }

  write(operation, bytes, signal) {
    return this.enqueue(async () => {
      this.check(signal);
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > this.interval)
        throw new RangeError('invalid upload write size');
      while (this.bytes + bytes > this.limit) {
        if (!this.receipts.size) this.acknowledge(signal);
        await this.waitForReceipt(signal, 'capacity');
        this.check(signal);
      }
      if (!Number.isSafeInteger(this.written + bytes))
        throw new RangeError('upload byte identity exhausted');
      // Reserve before writing: failed/partial sends cannot refund unknown bytes.
      this.written += bytes;
      this.stats.writes++;
      this.stats.reservedBytes += bytes;
      this.stats.peakDebtBytes = Math.max(this.stats.peakDebtBytes, this.bytes);
      const started = performance.now();
      try {
        await operation();
      } finally {
        this.stats.operationMs += Math.max(0, performance.now() - started);
      }
      this.check(signal);
      if (this.written - this.marked >= this.interval) {
        while (this.receipts.size >= 4) {
          await this.waitForReceipt(signal, 'slot');
          this.check(signal);
        }
        this.acknowledge(signal);
      }
    });
  }

  // Finish before closing the HTTP write side so no owner leaves timers behind.
  finish(signal) {
    return this.enqueue(async () => {
      const started = performance.now();
      try {
        await this.finishOwner(signal);
      } finally {
        this.stats.finishMs += Math.max(0, performance.now() - started);
      }
    });
  }

  async finishOwner(signal) {
      this.check(signal);
      while (this.receipts.size >= 4) {
        await this.waitForReceipt(signal, 'slot');
        this.check(signal);
      }
      if (this.bytes && this.marked < this.written) this.acknowledge(signal);
      await Promise.all([...this.receipts]
        .filter(receipt => receipt.signal === signal).map(receipt => receipt.done));
      this.check(signal);
  }

  acknowledge(signal) {
    const receipt = { target: this.written, signal };
    this.marked = this.written;
    this.receipts.add(receipt);
    this.stats.receiptStarts++;
    this.stats.peakReceipts = Math.max(this.stats.peakReceipts, this.receipts.size);
    // Non-throwing completion avoids unhandled rejections while writes advance.
    // Keep errors per owner: a cancelled upload must not poison another request.
    receipt.done = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return this.mux.ping({ signal });
    }).then(() => {
      this.received = Math.max(this.received, receipt.target);
    }, error => {
      if (!signal.aborted) this.failures.set(signal,
        new Error('Upload connection stopped responding', { cause: error }));
    }).finally(() => this.receipts.delete(receipt));
    return receipt.done;
  }
}
