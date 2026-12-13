import { it,expect } from 'vitest';
import { mkdtemp,readFile,rm,stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportReceipts } from '../src/restore.js';
import type { Database } from '../src/db.js';

it('creates private receipt exports and refuses to replace an existing generation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'receipts-')),path=join(dir,'export.json');
  const db={container:{items:{query:()=>({fetchAll:async()=>({resources:[]})})}}} as unknown as Database;
  try{
    expect(await exportReceipts(db,path)).toBe(0);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await expect(exportReceipts(db,path)).rejects.toMatchObject({code:'EEXIST'});
    expect(await readFile(path,'utf8')).toBe('[]');
  }finally{await rm(dir,{recursive:true,force:true});}
});
