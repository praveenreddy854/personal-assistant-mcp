import { it,expect,vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

it('drops delayed edits if a same-draft re-pair is already replacing the binding',async()=>{
  const pageOrigin='https://forms.example',tabId=7,sessionId='draft';
  let binding={bindingId:'old',sessionId,pageOrigin,tabId};
  const writing=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const save=vi.fn();
  let onMessage:Function;
  const chrome={
    storage:{
      session:{get:async()=>({binding}),set:async(next:any)=>{
        writing.resolve();await release.promise;binding=next.binding;
      }},
      local:{get:async()=>({pending:[]}),set:save}
    },
    runtime:{onMessage:{addListener:(fn:Function)=>{onMessage=fn;}}},
    tabs:{get:async()=>({url:pageOrigin}),onUpdated:{addListener(){}}},
    alarms:{create(){},onAlarm:{addListener(){}}},
    webNavigation:{getAllFrames:async()=>[{url:pageOrigin,frameId:0}]},
    scripting:{executeScript:async()=>[]}
  };
  const worker=await readFile(new URL('../extension/background.js',import.meta.url),'utf8');
  runInNewContext(worker,{chrome,URL,crypto,AbortSignal,setInterval(){},
    fetch:async()=>Response.json({capture_token:'replacement',page_origin:pageOrigin,session_id:sessionId})});
  const send=(message:object)=>new Promise(resolve=>onMessage(message,{tab:{id:tabId},url:pageOrigin},resolve));
  const pairing=send({type:'capture:start',tabId,pageOrigin,server:'https://memory.example',code:'test'});
  await writing.promise;
  const late=send({type:'capture:events',bindingId:'old',events:[{event_id:'stale'}]});
  release.resolve();
  expect(await pairing).toEqual({ok:true});
  expect(await late).toEqual({ignored:true});
  expect(save).not.toHaveBeenCalledWith(expect.objectContaining({pending:expect.any(Array)}));
});
