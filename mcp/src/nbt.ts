// Minecraft's binary save format, read only.
import { gunzipSync, inflateSync } from "node:zlib";

export type Tag = number | bigint | string | Buffer | number[] | Tag[] | Compound;
export type Compound = { [key: string]: Tag };

export const isCompound = (tag: Tag | undefined): tag is Compound =>
  typeof tag === "object" && !Array.isArray(tag) && !Buffer.isBuffer(tag);

class Reader {
  private at = 0;
  constructor(private readonly data: Buffer) {}

  private string(): string {
    const length = this.data.readUInt16BE(this.at);
    this.at += 2 + length;
    return this.data.toString("utf8", this.at - length, this.at);
  }

  private length(): number {
    this.at += 4;
    return this.data.readInt32BE(this.at - 4);
  }

  /** `keep` picks which of the compound's own tags to read. The rest are skipped. */
  private value(type: number, keep?: (key: string) => boolean): Tag {
    const { data } = this;
    switch (type) {
      case 1:
        return data.readInt8(this.at++);
      case 2:
        return data.readInt16BE((this.at += 2) - 2);
      case 3:
        return data.readInt32BE((this.at += 4) - 4);
      case 4:
        return data.readBigInt64BE((this.at += 8) - 8);
      case 5:
        return data.readFloatBE((this.at += 4) - 4);
      case 6:
        return data.readDoubleBE((this.at += 8) - 8);
      case 7: {
        const length = this.length();
        return data.subarray(this.at, (this.at += length));
      }
      case 8:
        return this.string();
      case 9: {
        const inner = data[this.at++]!;
        return Array.from({ length: Math.max(0, this.length()) }, () => this.value(inner));
      }
      case 10: {
        const out: Compound = {};
        for (let inner = data[this.at++]!; inner !== 0; inner = data[this.at++]!) {
          const key = this.string();
          if (!keep || keep(key)) out[key] = this.value(inner);
          else this.skip(inner);
        }
        return out;
      }
      case 11:
        return Array.from({ length: this.length() }, () => data.readInt32BE((this.at += 4) - 4));
      default:
        throw new Error(`No NBT tag has type ${type}`);
    }
  }

  private skip(type: number): void {
    const size = [0, 1, 2, 4, 8, 4, 8][type];
    if (size !== undefined) this.at += size;
    else if (type === 7 || type === 11) {
      // Read first: `at += length()` would add to where it was before the length.
      const length = this.length();
      this.at += type === 7 ? length : length * 4;
    } else if (type === 8) this.string();
    else if (type === 9) {
      const inner = this.data[this.at++]!;
      for (let left = this.length(); left > 0; left--) this.skip(inner);
    } else if (type === 10) {
      for (let inner = this.data[this.at++]!; inner !== 0; inner = this.data[this.at++]!) {
        this.string();
        this.skip(inner);
      }
    } else throw new Error(`No NBT tag has type ${type}`);
  }

  root(keep?: (key: string) => boolean): Compound {
    const type = this.data[this.at++]!;
    this.string();
    const value = this.value(type, keep);
    if (!isCompound(value)) throw new Error("The file doesn't start with a compound");
    return value;
  }

  /** Only what `keep` picks inside the root's `Level`, which is all a chunk has. */
  level(keep: (key: string) => boolean): Compound {
    this.at = 1;
    this.string();
    for (let inner = this.data[this.at++]!; inner !== 0; inner = this.data[this.at++]!) {
      if (this.string() === "Level") return this.value(inner, keep) as Compound;
      this.skip(inner);
    }
    throw new Error("The chunk has no Level");
  }
}

export const readNbt = (data: Buffer): Compound => new Reader(data[0] === 0x1f ? gunzipSync(data) : data).root();

/** The chunks of a region file, or those that `wanted` picks, by index. One without a `level` couldn't be read. */
export function* readRegion(region: Buffer, keep: (key: string) => boolean, wanted: (index: number) => boolean = () => true): Generator<{ index: number; level?: Compound }> {
  if (region.length < 8192) return;
  for (let index = 0; index < 1024; index++) {
    const at = (region.readUInt32BE(index * 4) >>> 8) * 4096;
    if (at === 0 || !wanted(index)) continue;
    let level: Compound | undefined;
    try {
      const length = region.readUInt32BE(at);
      const body = region.subarray(at + 5, at + 4 + length);
      level = new Reader(region[at + 4] === 1 ? gunzipSync(body) : inflateSync(body)).level(keep);
    } catch {
      // Caught mid-write, or broken. The caller decides.
    }
    yield { index, level };
  }
}
