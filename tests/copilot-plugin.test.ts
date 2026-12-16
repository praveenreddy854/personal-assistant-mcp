import { it,expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createApp } from '../src/app.js';
import { memberActor } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import type { MemoryService } from '../src/memory.js';

it('generates a portable Agent Plugins stdio server and authenticates with the runtime token',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'memory-plugins-')),root=join(dir,'artifacts/client-plugins/plugins/copilot');
  const token=randomUUID(),buildToken=randomUUID();
  const config=loadConfig({PUBLIC_URL:'https://memory.example',COSMOS_ENDPOINT:'https://memory.documents.azure.com/',AUTH_MODE:'token',SERVING_ENABLED:'true'});
  const memory={db:{hasGrant:async(actor:{subject:string})=>actor.subject===memberActor(token).subject}} as unknown as MemoryService;
  const server=createApp(config,memory).listen(0,'127.0.0.1');
  const client=new Client({name:'copilot-bridge-test',version:'1'});
  try{
    await new Promise<void>(resolve=>server.once('listening',resolve));
    const url=`http://127.0.0.1:${(server.address() as any).port}/mcp`;
    const template=join(dir,'gemini-extension.json');
    await writeFile(template,'public example');
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('scripts/package-plugins.mjs')],{
      cwd:dir,env:{MEMORY_URL:url,MEMORY_TOKEN:buildToken},timeout:10000});
    expect(stdout).not.toContain(url);
    expect(await readFile(template,'utf8')).toBe('public example');
    for(const path of ['gemini-extension.json','plugins/claude-code/.mcp.json','plugins/codex/config.toml','plugins/codex/install.sh']){
      const output=await readFile(join(dir,'artifacts/client-plugins',path),'utf8');
      expect(output).toContain(url);
      expect(output).not.toContain(buildToken);
    }
    const raw=await readFile(join(root,'mcp.json'),'utf8');
    expect(raw).not.toContain(buildToken);
    expect(await readFile(join(root,'bridge.mjs'),'utf8')).not.toContain(buildToken);
    const manifest=JSON.parse(await readFile(join(root,'plugin.json'),'utf8'));
    const spec=JSON.parse(raw);
    expect(spec).toEqual({
      $schema:'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers:{'personal-memory':{type:'stdio',command:'node',args:['${PLUGIN_ROOT}/bridge.mjs',url]}}
    });
    expect(manifest.$schema).toBe(spec.$schema.replace('mcp.schema','plugin.schema'));
    expect(JSON.parse(await readFile('plugins/copilot/mcp.json','utf8'))).toEqual(
      JSON.parse(raw.replace(url,'https://your-host.example/mcp')));
    const entry=spec.mcpServers['personal-memory'];
    const args=entry.args.map((arg:string)=>arg.replace('${PLUGIN_ROOT}',root));
    await client.connect(new StdioClientTransport({command:entry.command,args,env:{MEMORY_TOKEN:token}}));
    expect((await client.listTools()).tools).toHaveLength(11);
    const identity=await client.callTool({name:'whoami',arguments:{}});
    expect(identity.structuredContent).toMatchObject({issuer:'family-token',subject:memberActor(token).subject});
    expect(JSON.stringify(identity)).not.toContain(token);
  }finally{
    await client.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(dir,{recursive:true,force:true});
  }
});
