import { crc32 } from "node:zlib";

export const catalogFixture = {
  source: "artoo-fixture/delivery",
  skillId: "acceptance-notes",
  name: "Acceptance notes",
  installs: 12,
};

export function skillArchive(
  files: Record<string, string> = {
    "SKILL.md":
      "---\nname: acceptance-notes\ndescription: Document acceptance checks\n---\nReview the evidence. <b>Raw text only</b>",
    "references/notes.txt": "Controlled test resource",
  },
  revision = "a".repeat(40),
  mode = 0o100644,
) {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(`delivery-HEAD/skills/acceptance-notes/${path}`);
    const bytes = Buffer.from(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x0314, 4);
    header.copy(record, 6, 4);
    record.writeUInt32LE(mode * 65536, 38);
    record.writeUInt32LE(offset, 42);
    local.push(header, name, bytes);
    directory.push(record, name);
    offset += header.length + name.length + bytes.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(revision.length, 20);
  return Buffer.concat([...local, central, end, Buffer.from(revision)]);
}
