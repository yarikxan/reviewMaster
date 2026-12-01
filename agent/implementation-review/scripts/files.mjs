import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { noLinks } from './fingerprint.mjs';

// Node has no portable openat directory capability. Reject links, use no-follow
// where supported, compare the opened inode and recheck parents after bounded I/O.
export async function readPrivateFile(file, limit) {
  await noLinks(file);
  const before=await fs.lstat(file);
  if(!before.isFile()||before.size>limit)throw Error('Invalid or oversized local file');
  const handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try {
    const opened=await handle.stat();
    if(!opened.isFile()||opened.ino!==before.ino||opened.dev!==before.dev||opened.size>limit)throw Error('Local file changed while opening');
    const chunks=[];let total=0;
    while(true){const chunk=Buffer.alloc(Math.min(65536,limit+1-total));const {bytesRead}=await handle.read(chunk,0,chunk.length,null);if(!bytesRead)break;total+=bytesRead;if(total>limit)throw Error('Local file exceeds size limit');chunks.push(chunk.subarray(0,bytesRead));}
    const after=await handle.stat();
    await noLinks(file);
    const final=await fs.lstat(file);
    if(after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||final.ino!==opened.ino||final.dev!==opened.dev)throw Error('Local file changed during read');
    return Buffer.concat(chunks);
  } finally {await handle.close();}
}
export async function writePrivateFile(file, bytes) {
  await noLinks(path.dirname(file));
  const handle=await fs.open(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW??0),0o600);
  try {await handle.writeFile(bytes);await handle.sync();}
  finally {await handle.close();}
  await noLinks(file);
}
