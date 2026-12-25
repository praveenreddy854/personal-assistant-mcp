import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { it,expect } from 'vitest';
import { CaptureSchema } from '../src/models.js';

it('keeps repeated answers, group context and choice labels while skipping secret controls',async()=>{
  const events:any[]=[];
  const root:any={addEventListener(){},querySelectorAll:(selector:string)=>selector==='*'?[]:elements};
  const input=(name:string,text:string,value:string,extra={})=>({
    type:'text',name,value,tagName:'INPUT',labels:[{textContent:text}],getAttribute:()=>null,
    closest:(selector:string)=>selector==='fieldset'?{querySelector:()=>({textContent:'Medical history'})}:null,
    getRootNode:()=>root,...extra
  });
  const elements=[
    input('rx','Medication','A'),input('rx','Medication','B'),
    input('units','Units','1',{tagName:'SELECT',type:'select-one',selectedOptions:[{label:'milligrams'}]}),
    input('rxUse','Yes','1',{type:'radio',checked:false}),input('rxUse','No','0',{type:'radio',checked:true}),
    input('otp','Code','forbidden',{autocomplete:'section-login one-time-code'}),
    input('secret','Password','forbidden'),input('card','Payment','forbidden',{autocomplete:'cc-number'})
  ];
  const chrome={runtime:{sendMessage:async(message:any)=>{
    if(message.type==='capture:get-context')return {frameId:0,bindingId:'paired'};
    events.push(...message.events);return {queued:true};
  }}};
  const scope:any={chrome,crypto,document:root,location:{pathname:'/intake'},TextEncoder,setInterval(){}};
  runInNewContext(await readFile(new URL('../extension/capture.js',import.meta.url),'utf8'),scope);
  await scope.__personalMemorySnapshot();
  const captured=CaptureSchema.parse({events}).events;
  expect(captured.map(e=>e.value)).toEqual(['A','B','1','0']);
  expect(captured[0]!.field_key).not.toBe(captured[1]!.field_key);
  expect(captured[0]!.label).toBe('Medical history – Medication');
  expect(captured[2]!.display).toBe('milligrams');
  expect(captured[3]!.display).toBe('No');
  expect(CaptureSchema.safeParse({events:[{...captured[0],input_type:'password'}]}).success).toBe(false);
  elements[1]!.value='C';
  await scope.__personalMemorySnapshot();
  expect(events).toHaveLength(5);
  expect(events.at(-1)).toMatchObject({value:'C',field_key:captured[1]!.field_key});
});
