import { ESPLoader, Transport } from 'esptool-js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const BAUD = 921600;

export class Device {
  constructor(onLine, onLost) { this.onLine = onLine; this.onLost = onLost; }

  async choose() { this.port = await navigator.serial.requestPort(); }

  async open() {
    await this.port.open({ baudRate: BAUD, bufferSize: 65536 });
    this.closing = false;
    this.writer = this.port.writable.getWriter();
    this.loop = this.read();
  }

  async read() {
    const dec = new TextDecoder();
    let rest = '';
    while (this.port.readable && !this.closing) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          const lines = (rest + dec.decode(value, { stream: true })).split('\n');
          rest = lines.pop().slice(-1000);
          for (const l of lines) this.onLine(l.trim());
        }
      } catch (e) {
        if (!this.port.readable) { if (!this.closing) this.onLost(); break; } // unplugged; other errors are bad bytes
      } finally { this.reader.releaseLock(); }
    }
  }

  async close() {
    this.closing = true;
    try { await this.reader?.cancel(); } catch { /* already gone */ }
    await this.loop;
    try { this.writer?.releaseLock(); } catch { /* already gone */ }
    try { await this.port.close(); } catch { /* already gone */ }
  }

  send(line) { return this.writer.write(new TextEncoder().encode('\n' + line + '\n')); }

  join(country, name, password) { return this.send(`WIFI ${country} ${b64(name)} ${password ? b64(password) : '-'}`); }

  // true if the checker is already on the board
  async hasFirmware(tries = 8) {
    let found = false;
    const before = this.onLine;
    // routerflip: the first name of the same program
    this.onLine = (l) => { if (/^HELLO,(wiflip|routerflip),/.test(l)) found = true; };
    try {
      for (let i = 0; i < tries && !found; i++) { await this.send('WHO'); await wait(300); }
    } finally { this.onLine = before; }
    return found;
  }

  // Writes the firmware. The port must be closed. files: [{ data: Uint8Array, address }]
  async install(files, onProgress) {
    const transport = new Transport(this.port, false);
    const quiet = { clean() {}, write() {}, writeLine() {} };
    const total = files.reduce((n, f) => n + f.data.length, 0);
    try {
      const loader = new ESPLoader({ transport, baudrate: 460800, terminal: quiet });
      const chip = await loader.main();
      if (!/ESP32-S3/i.test(chip)) throw new Error('WRONG_CHIP');
      await loader.writeFlash({
        fileArray: files, flashMode: 'dio', flashFreq: '80m', flashSize: '4MB', eraseAll: false, compress: true,
        reportProgress: (i, written, size) => onProgress((files.slice(0, i).reduce((n, f) => n + f.data.length, 0) + files[i].data.length * written / size) / total),
      });
      await loader.after('hard_reset');
    } finally { try { await transport.disconnect(); } catch { /* the board may already have restarted */ } }
  }

  // After an install the built-in USB port comes back as a new connection
  async reopen() {
    for (let i = 0; i < 12; i++) {
      await wait(700);
      const ports = await navigator.serial.getPorts();
      const same = (p) => { const a = p.getInfo(), b = this.port.getInfo(); return a.usbVendorId === b.usbVendorId && a.usbProductId === b.usbProductId; };
      for (const p of [this.port, ...ports.filter((q) => q !== this.port && same(q))]) {
        this.port = p;
        try { await this.open(); } catch { continue; }
        if (await this.hasFirmware(4)) return true;
        await this.close();
      }
    }
    return false;
  }
}
