export class ByteQueue {
  #chunks = [];
  #head = 0;
  #bytes = 0;

  constructor(maxBytes, chunkSize = 16384) {
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes <= 0 ||
      !Number.isSafeInteger(chunkSize) ||
      chunkSize <= 0
    )
      throw new RangeError('positive response queue limits required');
    this.maxBytes = maxBytes;
    this.chunkSize = Math.min(chunkSize, maxBytes);
  }

  get length() {
    return this.#chunks.length - this.#head;
  }
  get byteLength() {
    return this.#bytes;
  }

  push(bytes) {
    if (bytes.length > this.maxBytes - this.#bytes) throw new RangeError('response queue exceeded');
    this.#bytes += bytes.length;
    while (bytes.length) {
      let chunk = this.#chunks.at(-1);
      if (!chunk || chunk.used === chunk.bytes.length) {
        chunk = { bytes: new Uint8Array(this.chunkSize), used: 0 };
        this.#chunks.push(chunk);
      }
      const count = Math.min(bytes.length, chunk.bytes.length - chunk.used);
      chunk.bytes.set(bytes.subarray(0, count), chunk.used);
      chunk.used += count;
      bytes = bytes.subarray(count);
    }
  }

  shift() {
    if (!this.length) return undefined;
    const chunk = this.#chunks[this.#head];
    this.#chunks[this.#head++] = undefined;
    this.#bytes -= chunk.used;
    if (!this.length) this.clear();
    else if (this.#head >= 256 && this.#head * 2 >= this.#chunks.length) {
      this.#chunks = this.#chunks.slice(this.#head);
      this.#head = 0;
    }
    return chunk.bytes.subarray(0, chunk.used);
  }

  clear() {
    this.#chunks = [];
    this.#head = 0;
    this.#bytes = 0;
  }
}
