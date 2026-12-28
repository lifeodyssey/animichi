// Every read is relative to its own box. DataView rejects short fields and
// validRaster turns RangeError into a rejected thumbnail on either read path.
class Fields {
  private pos = 0;

  constructor(private readonly bytes: DataView) {}

  get remaining(): number {
    return this.bytes.byteLength - this.pos;
  }

  read(width: number): number {
    const start = this.pos;
    this.pos += width;
    if (width === 0) return 0;
    if (width === 2) return this.bytes.getUint16(start);
    if (width === 4) return this.bytes.getUint32(start);
    const value = Number(this.bytes.getBigUint64(start));
    if (!Number.isSafeInteger(value)) throw new RangeError("unsafe AVIF offset");
    return value;
  }
}

interface Layout {
  version: number;
  offset: number;
  length: number;
  base: number;
  index: number;
}

function layout(fields: Fields): Layout {
  const header = fields.read(4);
  const version = header >>> 24;
  if (version > 2 || (header & 0xffffff)) throw new RangeError("invalid iloc header");
  const sizes = fields.read(2);
  const offset = sizes >>> 12;
  const length = (sizes >>> 8) & 15;
  const base = (sizes >>> 4) & 15;
  const index = sizes & 15;
  if (![offset, length, base, index].every((width) => [0, 4, 8].includes(width))) throw new RangeError("invalid iloc widths");
  if (version === 0 && index) throw new RangeError("reserved iloc bits");
  return { version, offset, length, base, index };
}

export function validItems(iloc: DataView, fileBytes: number, idatBytes: number): boolean {
  const fields = new Fields(iloc);
  const format = layout(fields);
  const count = fields.read(format.version === 2 ? 4 : 2);
  for (let i = 0; i < count; i++) {
    const limit = itemLimit(fields, format.version, fileBytes, idatBytes);
    if (!validExtents(fields, format, limit)) return false;
  }
  return count > 0 && fields.remaining === 0;
}

function itemLimit(fields: Fields, version: number, fileBytes: number, idatBytes: number): number {
  fields.read(version === 2 ? 4 : 2); // item_ID
  const method = version === 0 ? 0 : fields.read(2);
  // The upper twelve bits of the method field are reserved.
  if (method > 1 || fields.read(2) !== 0) throw new RangeError("unsupported item reference");
  return method === 0 ? fileBytes : idatBytes;
}

function validExtents(fields: Fields, format: Layout, limit: number): boolean {
  const available = limit - fields.read(format.base);
  const count = fields.read(2);
  if (count === 0 || available <= 0) return false;
  // Absent offset and length denote the remaining payload. Do not iterate
  // untrusted counts when no per-extent fields consume input.
  if (format.index + format.offset + format.length === 0) return count === 1;
  for (let i = 0; i < count; i++) {
    fields.read(format.index);
    const offset = fields.read(format.offset);
    if (offset >= available || fields.read(format.length) > available - offset) return false;
  }
  return true;
}

function table(data: DataView): Fields {
  const fields = new Fields(data);
  if (fields.read(4) !== 0) throw new RangeError("invalid sample table header");
  return fields;
}

function rowCount(fields: Fields, width: number): number {
  const count = fields.read(4);
  if (!count || fields.remaining !== count * width) throw new RangeError("invalid sample table length");
  return count;
}

function sampleSizes(data: DataView) {
  const fields = table(data);
  const fixed = fields.read(4);
  const count = rowCount(fields, fixed ? 0 : 4);
  return { fields, fixed, count };
}

function fitsChunk(sizes: ReturnType<typeof sampleSizes>, count: number, available: number): boolean {
  if (count > sizes.count) return false;
  sizes.count -= count;
  if (sizes.fixed) return count <= Math.floor(available / sizes.fixed);
  for (let i = 0; i < count; i++) {
    const size = sizes.fields.read(4);
    if (!size || size > available) return false;
    available -= size;
  }
  return true;
}

// stsc is run-length encoded. Chunks are one-based, each run ends just
// before the next first_chunk, and every chunk must be mapped exactly once.
function* chunkCounts(data: DataView, chunks: number) {
  const fields = table(data);
  const rows = rowCount(fields, 12);
  let first = fields.read(4);
  if (first !== 1) throw new RangeError("unmapped first chunk");
  for (let i = 0; i < rows; i++) {
    const samples = fields.read(4);
    if (!samples || !fields.read(4)) throw new RangeError("invalid stsc entry");
    const next = i + 1 === rows ? chunks + 1 : fields.read(4);
    if (next <= first || next > chunks + 1) throw new RangeError("invalid stsc run");
    for (; first < next; first++) yield samples;
  }
}

function chunkOffsets(tables: Map<string, DataView>) {
  const offsets = tables.get("stco") ?? tables.get("co64");
  if (!offsets || (tables.has("stco") && tables.has("co64"))) throw new RangeError("invalid chunk offsets");
  const width = tables.has("co64") ? 8 : 4;
  const fields = table(offsets);
  return { count: rowCount(fields, width), next: () => fields.read(width) };
}

export function validSamples(tables: Map<string, DataView>, fileBytes: number): boolean {
  const mapping = tables.get("stsc");
  const sizes = tables.get("stsz");
  if (!mapping || !sizes || tables.has("stz2")) return false;
  const offsets = chunkOffsets(tables);
  const samples = sampleSizes(sizes);
  for (const count of chunkCounts(mapping, offsets.count)) {
    if (!fitsChunk(samples, count, fileBytes - offsets.next())) return false;
  }
  return samples.count === 0;
}
