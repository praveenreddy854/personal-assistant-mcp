import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Database } from '../src/db.js';
import { MemoryService } from '../src/memory.js';
import { context, extraction, fixture, options, rows, setupDatabase, ScriptedAI } from './helpers.js';

it('recovers views with canonical facts across independent Cosmos clients and deletion journals',async()=>{
  const admin=await setupDatabase();
  const f=await fixture(admin);
  const writer=new Database({...options,batchSize:2});
  try{
    const ai=new ScriptedAI(),memory=new MemoryService(writer,ai,'test-embedding-v1');
    ai.extractions.push(extraction(f.vault,[{predicate:'preferred_color',value:'indigo',quote:'indigo',value_quote:'indigo'}]));
    const result=await memory.remember(f.actor,'indigo',context,randomUUID()) as any;
    expect((await rows(f,'views')).map(r=>r.id).sort()).toEqual(['context','overview']);
    const first=await f.memory.lookup(f.actor,'preferred color',1,{mode:'fast'});
    expect(first).toMatchObject({mode:'fast',claims:[{value:'indigo'}],evidence:[{source_id:result.source_id}]});
    // Simulate a legacy partition with no materialized records.
    await admin.withVault(f.actor,true,async tx=>{
      await tx.remove('views','overview');
      await tx.remove('views','context');
    });
    await Promise.all([memory,f.memory].map(async reader=>{
      expect(await reader.lookup(f.actor,'overview',0)).toMatchObject({topics:[{count:1}]});
    }));
    const proposal=await memory.proposeForget(f.actor,result.claim_ids,'Forget my color');
    await memory.decide(f.actor,proposal.proposal_id,'approve','Forget my color');
    expect((await f.memory.lookup(f.actor,'color',2,{mode:'fast'})).claims).toEqual([]);
    const head=await admin.recover(f.vault);
    expect(head?.maintenance).toBeUndefined();
    expect((await rows(f,'views')).every(row=>row.revision===head?.revision)).toBe(true);
  }finally{await writer.close();await f.db.close();await admin.close();}
});
