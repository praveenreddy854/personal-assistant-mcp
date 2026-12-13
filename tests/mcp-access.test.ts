import { it,expect,vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcp } from '../src/app.js';
import { MemoryService } from '../src/memory.js';
import { FormService } from '../src/forms.js';
import { MemoryError } from '../src/errors.js';
import type { Database } from '../src/db.js';
import { ScriptedAI } from './helpers.js';

it('allows MCP onboarding but never embeds a question before vault authorization',async()=>{
  const actor={issuer:'https://identity.example',subject:'not-yet-invited',clientId:'pilot'};
  const ai=new ScriptedAI(),embed=vi.spyOn(ai,'embed'),answer=vi.spyOn(ai,'answer');
  const db={async withVault(){throw new MemoryError('not_invited','Invitation required.',403);}} as unknown as Database;
  const memory=new MemoryService(db,ai,'v1');
  const server=createMcp(actor,memory,new FormService(memory));
  const client=new Client({name:'onboarding-test',version:'1'});
  const [local,remote]=InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  try{
    await client.connect(local);
    expect((await client.listTools()).tools).toHaveLength(11);
    expect((await client.callTool({name:'whoami',arguments:{}})).structuredContent).toMatchObject({subject:actor.subject});
    const result=await client.callTool({name:'recall',arguments:{question:'What is my name?'}});
    expect(result.isError).toBe(true);
    expect(result.content).toMatchObject([{text:expect.stringContaining('not_invited')}]);
    expect(embed).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  }finally{await client.close();await server.close();}
});
