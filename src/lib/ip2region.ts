import fs from 'node:fs';
import net from 'node:net';

const HEADER_SIZE = 256;
const VECTOR_INDEX_ROWS = 256;
const VECTOR_INDEX_COLS = 256;
const VECTOR_INDEX_SIZE = 8;
const VECTOR_BLOCK_SIZE = VECTOR_INDEX_ROWS * VECTOR_INDEX_COLS * VECTOR_INDEX_SIZE;
const SEGMENT_INDEX_SIZE = 14; // sip(4) + eip(4) + dataLen(2) + dataPtr(4)

function ipv4ToUInt32(ip: string): number | null {
  const clean = ip.replace(/^::ffff:/i, '').trim();
  if (!net.isIPv4(clean)) {
    return null;
  }
  const parts = clean.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const n =
    ((Number(parts[0]) << 24) |
      (Number(parts[1]) << 16) |
      (Number(parts[2]) << 8) |
      Number(parts[3])) >>>
    0;
  return n;
}

export class Ip2RegionSearcher {
  private readonly dbPath: string;
  private fd: number | null = null;
  private vectorIndex: Buffer | null = null;
  private loaded = false;

  constructor(dbPath: string) {
    this.dbPath = dbPath.trim();
  }

  private ensureLoaded(): boolean {
    if (this.loaded) {
      return Boolean(this.vectorIndex && this.fd !== null);
    }
    this.loaded = true;
    if (!this.dbPath || !fs.existsSync(this.dbPath)) {
      return false;
    }

    let fd: number | null = null;
    try {
      fd = fs.openSync(this.dbPath, 'r');
      const hdr = Buffer.allocUnsafe(HEADER_SIZE);
      const hdrBytes = fs.readSync(fd, hdr, 0, HEADER_SIZE, 0);
      if (hdrBytes < 20) {
        fs.closeSync(fd);
        return false;
      }

      const version = hdr.readUInt16LE(0);
      const ipVer = hdr.readUInt16LE(16);
      if (version >= 3 && ipVer !== 0 && ipVer !== 4) {
        fs.closeSync(fd);
        return false;
      }

      const vec = Buffer.allocUnsafe(VECTOR_BLOCK_SIZE);
      const vecBytes = fs.readSync(fd, vec, 0, VECTOR_BLOCK_SIZE, HEADER_SIZE);
      if (vecBytes !== VECTOR_BLOCK_SIZE) {
        fs.closeSync(fd);
        return false;
      }

      this.vectorIndex = vec;
      this.fd = fd;
      return true;
    } catch {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
      return false;
    }
  }

  private readAt(offset: number, length: number): Buffer | null {
    if (this.fd === null) {
      return null;
    }
    const buf = Buffer.allocUnsafe(length);
    const bytesRead = fs.readSync(this.fd, buf, 0, length, offset);
    return bytesRead === length ? buf : null;
  }

  search(ip: string): string | null {
    if (!this.ensureLoaded() || !this.vectorIndex) {
      return null;
    }

    const ipInt = ipv4ToUInt32(ip);
    if (ipInt === null) {
      return null;
    }

    const il0 = (ipInt >>> 24) & 0xff;
    const il1 = (ipInt >>> 16) & 0xff;
    const idx = il0 * VECTOR_INDEX_COLS * VECTOR_INDEX_SIZE + il1 * VECTOR_INDEX_SIZE;

    const sPtr = this.vectorIndex.readUInt32LE(idx);
    const ePtr = this.vectorIndex.readUInt32LE(idx + 4);
    if (sPtr === 0 || ePtr < sPtr) {
      return null;
    }

    let lIdx = 0;
    let hIdx = Math.floor((ePtr - sPtr) / SEGMENT_INDEX_SIZE);
    while (lIdx <= hIdx) {
      const mid = (lIdx + hIdx) >>> 1;
      const pos = sPtr + mid * SEGMENT_INDEX_SIZE;
      const buf = this.readAt(pos, SEGMENT_INDEX_SIZE);
      if (!buf) {
        return null;
      }

      const sip = buf.readUInt32LE(0);
      const eip = buf.readUInt32LE(4);
      const dataLen = buf.readUInt16LE(8);
      const dataPtr = buf.readUInt32LE(10);

      if (ipInt < sip) {
        hIdx = mid - 1;
      } else if (ipInt > eip) {
        lIdx = mid + 1;
      } else {
        if (dataLen === 0) {
          return null;
        }
        const raw = this.readAt(dataPtr, dataLen);
        return raw ? raw.toString('utf8').trim() : null;
      }
    }

    return null;
  }

  close(): void {
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch {
        // ignore close error
      }
      this.fd = null;
    }
    this.vectorIndex = null;
    this.loaded = false;
  }
}
