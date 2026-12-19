// TIFF piramidal sintético de gran dimensión con tiles compartidos: permite
// comprobar todas las escalas sin generar ni transferir un archivo de cientos de MB.
export function magnificationTiff(description, secondaryDescription = '') {
  const sizes = [[16384, 12288], [8192, 6144], [4096, 3072], [2048, 1536], [1024, 768], [512, 384], [256, 192]];
  let offset = 8;
  const layouts = sizes.map(([width, height], index) => {
    const text = Buffer.from((index === 0 ? description || '' : secondaryDescription) + '\0', 'ascii');
    const count = Math.ceil(width / 256) * Math.ceil(height / 256);
    const layout = { width, height, text, count, ifd: offset };
    offset += 2 + 13 * 12 + 4;
    layout.bits = offset; offset += 6;
    layout.offsets = offset; offset += count * 4;
    layout.counts = offset; offset += count * 4;
    layout.description = offset; offset += Math.max(4, text.length);
    if (offset % 2) offset++;
    return layout;
  });
  const pixels = offset, tileBytes = 256 * 256 * 3;
  const buffer = Buffer.alloc(pixels + tileBytes);
  buffer.write('II'); buffer.writeUInt16LE(42, 2); buffer.writeUInt32LE(8, 4);
  layouts.forEach((item, index) => {
    let pos = item.ifd;
    buffer.writeUInt16LE(13, pos); pos += 2;
    const tag = (id, type, count, value) => {
      buffer.writeUInt16LE(id, pos); buffer.writeUInt16LE(type, pos + 2);
      buffer.writeUInt32LE(count, pos + 4); buffer.writeUInt32LE(value, pos + 8); pos += 12;
    };
    tag(254, 4, 1, index ? 1 : 0); tag(256, 4, 1, item.width); tag(257, 4, 1, item.height);
    tag(258, 3, 3, item.bits); tag(259, 3, 1, 1); tag(262, 3, 1, 2);
    tag(270, 2, item.text.length, item.text.length <= 4 ? item.text.readUIntLE(0, item.text.length) : item.description);
    tag(277, 3, 1, 3); tag(284, 3, 1, 1); tag(322, 4, 1, 256); tag(323, 4, 1, 256);
    tag(324, 4, item.count, item.count === 1 ? pixels : item.offsets);
    tag(325, 4, item.count, item.count === 1 ? tileBytes : item.counts);
    buffer.writeUInt32LE(layouts[index + 1]?.ifd || 0, pos);
    [0, 2, 4].forEach(byte => buffer.writeUInt16LE(8, item.bits + byte));
    for (let tile = 0; tile < item.count; tile++) {
      buffer.writeUInt32LE(pixels, item.offsets + tile * 4); buffer.writeUInt32LE(tileBytes, item.counts + tile * 4);
    }
    item.text.copy(buffer, item.description);
  });
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    buffer.set(x < 10 || y < 10 ? [120, 65, 120] : [230, 175 + x % 40, 210 + y % 30], pixels + (y * 256 + x) * 3);
  }
  return buffer;
}
