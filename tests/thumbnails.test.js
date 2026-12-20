import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { open } from 'node:fs/promises';
import sharp from 'sharp';
import { encodeThumbnail, createThumbnails, thumbnailPath } from '../server/thumbnails.js';
import { reducedTiff } from '../server/shared-tiff.js';
import { createGcsObjects } from '../server/uploads.js';

const item = { slide:'slides/uploads/sample.svs', generation:'123' };
function storage() {
  const map = new Map();
  return { map, hasThumbnail: async k => map.has(k), readThumbnail: async k => map.get(k),
    saveThumbnail: async (key,bytes) => map.set(key,bytes) };
}

test('La miniatura es independiente, privada por versión y sin metadatos del JPEG', async () => {
  const objects = storage();
  const photos = createThumbnails(objects, () => { throw Error('No se esperaba abrir el original'); });
  const source = await sharp({ create:{ width:1000,height:700,channels:3,background:'blue' } })
    .withMetadata().jpeg().toBuffer();
  const photo = {...item, kind:'photo'};
  assert.ok(await photos.ensure(photo,source));
  assert.ok(await photos.ensure(photo));
  const data = await photos.read(photo);
  assert.ok(data.length < 128 * 1024);
  const info = await sharp(data).metadata();
  assert.equal(info.width,360);
  assert.equal(info.exif,undefined);
  assert.equal(await photos.read({...photo,generation:'124'}),undefined);
  assert.equal(await photos.ensure({...photo,generation:'124'},Buffer.from('bad')),false);
  assert.equal(objects.map.size,1);
});

test('Purgar una carga borra su derivado solo si se pudo retirar la generación correcta', async t => {
  const old = process.env.GCS_PURGE_ENABLED;
  process.env.GCS_PURGE_ENABLED = 'true';
  t.after(()=>{ if (old===undefined) delete process.env.GCS_PURGE_ENABLED; else process.env.GCS_PURGE_ENABLED=old; });
  const paths=[];
  const objects=createGcsObjects({}, {bucket:()=>({file:path=>({delete:async opts=>{
    if(opts.ifGenerationMatch==='124') throw Object.assign(Error(),{code:412});
    paths.push(path);
  }})})});
  await assert.rejects(objects.deleteUpload(item.slide,'124'));
  assert.equal(paths.length,0);
  await objects.deleteUpload(item.slide,'123');
  assert.deepEqual(paths,[item.slide,thumbnailPath(item.slide,'123')]);
});

test('El nivel reducido de un TIFF JPEG en teselas genera una miniatura legible', async () => {
  const tiff = await sharp({create:{width:512,height:512,channels:3,background:'green'}})
    .tiff({tile:true,tileWidth:256,tileHeight:256,compression:'jpeg'}).toBuffer();
  const reduced = await reducedTiff(async (s,n)=>tiff.subarray(s,s+n), tiff.length);
  const jpeg = await encodeThumbnail(reduced);
  const metadata = await sharp(jpeg).metadata();
  assert.equal(metadata.width,360);
  assert.equal(metadata.format,'jpeg');
});

test('SVS real genera una sola miniatura con rangos y luego se consulta sin leer el original',
  { skip: !process.env.WSI_THUMBNAIL_SVS }, async t => {
    const file = await open(process.env.WSI_THUMBNAIL_SVS);
    const {size} = await file.stat();
    let bytes=0;
    const server=createServer(async (req,res)=>{
      const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
      const length=Number(b)-Number(a)+1;
      const buf=Buffer.alloc(length);
      await file.read(buf,0,length,Number(a));
      bytes+=length;
      res.writeHead(206,{'Content-Length':length,'Content-Range':'bytes '+a+'-'+b+'/'+size});
      res.end(buf);
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(async()=>{server.closeAllConnections();server.close();await file.close();});
    const objects=storage();
    const previews=createThumbnails(objects,async()=>({url:'http://127.0.0.1:'+server.address().port}));
    assert.deepEqual(await Promise.all([previews.ensure(item),previews.ensure(item)]),[true,true]);
    const before=bytes;
    assert.ok(before>0 && before<size);
    const image=await previews.read(item);
    assert.ok(image.length<128*1024);
    assert.equal((await sharp(image).metadata()).format,'jpeg');
    assert.ok(await previews.ensure(item));
    assert.equal(bytes,before);
    t.diagnostic('Bytes leídos del SVS '+before+' · JPEG '+image.length);
  });
