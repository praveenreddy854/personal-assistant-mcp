import { it,expect,vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const script=await readFile(new URL('../extension/popup.js',import.meta.url),'utf8');
const request={type:'capture:start',server:'https://memory.example',code:'one-use-code',tabId:7,pageOrigin:'https://forms.example'};

async function submit(confirmed:boolean,retryResult:object){
  const start=vi.fn().mockResolvedValueOnce({pendingConfirmation:true}).mockResolvedValueOnce(retryResult);
  const confirm=vi.fn(()=>confirmed);
  const elements=new Map<string,any>();
  const document={getElementById(id:string){
    if(!elements.has(id))elements.set(id,{value:'',addEventListener(name:string,fn:Function){this[name]=fn;}});
    return elements.get(id);
  }};
  const chrome={
    runtime:{sendMessage:async(message:{type:string})=>message.type==='capture:start'?start(message):{pending:1}},
    tabs:{query:async()=>[{id:7,url:'https://forms.example/form'}]},
    permissions:{contains:async()=>true}
  };
  const field=document.getElementById;
  field('server').value=request.server;
  field('code').value=request.code;
  runInNewContext(script,{chrome,document,confirm,URL,setInterval(){}});
  await field('pair-form').submit({preventDefault(){}});
  expect(field('start').disabled).toBe(false);
  expect(confirm).toHaveBeenCalledOnce();
  expect(start).toHaveBeenNthCalledWith(1,request);
  return {start,code:field('code').value,details:field('details').textContent};
}

it('keeps the pairing code and queued edits on cancellation',async()=>{
  const result=await submit(false,{ok:true});
  expect(result.start).toHaveBeenCalledOnce();
  expect(result.code).toBe(request.code);
});
it('retries the same pairing after confirmation and clears the code only on success',async()=>{
  const result=await submit(true,{ok:true});
  expect(result.start).toHaveBeenCalledTimes(2);
  expect(result.start).toHaveBeenNthCalledWith(2,{...request,discardPending:true});
  expect(result.code).toBe('');
});
it('preserves the code and displays the failure if the confirmed retry fails',async()=>{
  const result=await submit(true,{error:'Pairing failed'});
  expect(result.code).toBe(request.code);
  expect(result.details).toBe('Pairing failed');
});
