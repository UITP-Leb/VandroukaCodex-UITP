import zlib from "node:zlib";

const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

/**
 * Entries of a ZIP archive, read without an external program: GNU tar cannot open ZIP files.
 * Throws when the archive has no valid list of entries; `read()` throws when one entry cannot be extracted.
 */
export function readZip(archive) {
  let end = archive.length - 22;
  while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("not a ZIP archive");
  const count = archive.readUInt16LE(end + 10);
  let offset = archive.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new Error("ZIP64 archives are not supported");
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) throw new Error("damaged list of ZIP entries");
    const flags = archive.readUInt16LE(offset + 8);
    const method = archive.readUInt16LE(offset + 10);
    const checksum = archive.readUInt32LE(offset + 16);
    const packedSize = archive.readUInt32LE(offset + 20);
    const size = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const headerOffset = archive.readUInt32LE(offset + 42);
    const name = archive.toString("utf8", offset + 46, offset + 46 + nameLength);
    entries.push({
      name,
      read() {
        if (flags & 1) throw new Error("encrypted entry");
        if (size > MAX_ENTRY_BYTES) throw new Error("entry is too large");
        if (archive.readUInt32LE(headerOffset) !== 0x04034b50) throw new Error("damaged entry header");
        const start = headerOffset + 30 + archive.readUInt16LE(headerOffset + 26) + archive.readUInt16LE(headerOffset + 28);
        const packed = archive.subarray(start, start + packedSize);
        let content;
        if (method === 0) content = packed;
        else if (method === 8) content = zlib.inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) });
        else throw new Error(`unsupported compression method ${method}`);
        if (content.length !== size || zlib.crc32(content) !== checksum) throw new Error("entry does not match its checksum");
        return content;
      },
    });
    offset += 46 + nameLength + archive.readUInt16LE(offset + 30) + archive.readUInt16LE(offset + 32);
  }
  return entries;
}
