// TIFF RGB piramidal de prueba, generado en memoria. No contiene tejido real.
export function createDemoTiff() {
  const levels = [[1024, 768], [512, 384], [256, 192]];
  const tileSize = 256;
  const entries = 12;
  const ifdBytes = 2 + entries * 12 + 4;
  const layouts = [];
  let cursor = 8 + levels.length * ifdBytes;
  for (const [width, height] of levels) {
    const count = Math.ceil(width / tileSize) * Math.ceil(height / tileSize);
    const layout = { width, height, count, bits: cursor, offsets: cursor + 8, counts: cursor + 8 + count * 4 };
    cursor += 8 + count * 8;
    layouts.push(layout);
  }
  for (const layout of layouts) {
    layout.pixels = cursor;
    cursor += layout.count * tileSize * tileSize * 3;
  }
  const buffer = Buffer.alloc(cursor);
  buffer.write('II', 0);
  buffer.writeUInt16LE(42, 2);
  buffer.writeUInt32LE(8, 4);
  layouts.forEach((layout, level) => {
    let pos = 8 + level * ifdBytes;
    buffer.writeUInt16LE(entries, pos); pos += 2;
    function tag(id, type, count, value) {
      buffer.writeUInt16LE(id, pos);
      buffer.writeUInt16LE(type, pos + 2);
      buffer.writeUInt32LE(count, pos + 4);
      buffer.writeUInt32LE(value, pos + 8);
      pos += 12;
    }
    tag(254, 4, 1, level ? 1 : 0);
    tag(256, 4, 1, layout.width); tag(257, 4, 1, layout.height);
    tag(258, 3, 3, layout.bits); tag(259, 3, 1, 1); tag(262, 3, 1, 2);
    tag(277, 3, 1, 3); tag(284, 3, 1, 1);
    tag(322, 4, 1, tileSize); tag(323, 4, 1, tileSize);
    const bytes = tileSize * tileSize * 3;
    tag(324, 4, layout.count, layout.count === 1 ? layout.pixels : layout.offsets);
    tag(325, 4, layout.count, layout.count === 1 ? bytes : layout.counts);
    buffer.writeUInt32LE(level < layouts.length - 1 ? 8 + (level + 1) * ifdBytes : 0, pos);
    [0, 2, 4].forEach(offset => buffer.writeUInt16LE(8, layout.bits + offset));
    const cols = Math.ceil(layout.width / tileSize);
    for (let tile = 0; tile < layout.count; tile++) {
      buffer.writeUInt32LE(layout.pixels + tile * bytes, layout.offsets + tile * 4);
      buffer.writeUInt32LE(bytes, layout.counts + tile * 4);
      for (let y = 0; y < tileSize; y++) for (let x = 0; x < tileSize; x++) {
        const u = ((tile % cols) * tileSize + x) / layout.width;
        const v = (Math.floor(tile / cols) * tileSize + y) / layout.height;
        const dx = (u - .5) / .43, dy = (v - .5) / .39;
        const edge = dx * dx + dy * dy + .09 * Math.sin(u * 30) * Math.cos(v * 23);
        let rgb = [248, 245, 247];
        if (edge < 1) {
          const stroma = Math.sin(u * 155 + Math.sin(v * 50) * 3) * Math.cos(v * 140);
          const nucleus = Math.sin(u * 730 + Math.cos(v * 99)) * Math.sin(v * 680 + Math.sin(u * 80));
          rgb = nucleus > .65 ? [103, 66, 139] : [224 + stroma * 14, 166 + stroma * 20, 202 + stroma * 12];
          const lumen = Math.sin(u * 38 + Math.sin(v * 20)) ** 2 + Math.cos(v * 35 + u * 7) ** 2;
          if (lumen < .15) rgb = [249, 239, 246];
        }
        const pixel = layout.pixels + tile * bytes + (y * tileSize + x) * 3;
        buffer.set(rgb.map(Math.round), pixel);
      }
    }
  });
  return buffer;
}
