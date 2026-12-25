import { test,expect } from '@playwright/test';
import { resolve } from 'node:path';
import { FieldSchema } from '../../src/models.js';

test('collects repeated medication rows, selection labels, explicit negatives and edits in Chromium',async({page})=>{
  await page.route('https://intake.example/**',route=>route.fulfill({contentType:'text/html',body:`
    <form><fieldset><legend>Prescription</legend>
    <label>Medication<input name="med" value="A"></label>
    <label>Medication<input name="med" value="B"></label>
    <label for="units">Units</label><select id="units"><option value="01">mg</option></select>
    </fieldset><fieldset><legend>Any reaction?</legend>
    <label><input type="radio" name="reaction" value="1">Yes</label>
    <label><input type="radio" name="reaction" value="0" checked>No</label></fieldset>
    <input autocomplete="section-1 cc-number" value="private"><input type="password" value="secret">
    </form>`}));
  await page.goto('https://intake.example/');
  await page.evaluate(()=>{
    const w=window as any;
    w.events=[];
    w.chrome??={};
    w.chrome.runtime={sendMessage:async(message:any)=>{
      if(message.type==='capture:get-context')return {bindingId:'test',frameId:0};
      w.events.push(...message.events);return {queued:true};
    }};
  });
  await page.addScriptTag({path:resolve('extension/capture.js')});
  const snapshot=()=>page.evaluate(async()=>{
    await (window as any).__personalMemorySnapshot();
    return (window as any).events;
  });
  const fields=await snapshot();
  expect(fields.map((f:any)=>f.value)).toEqual(['A','B','01','0']);
  expect(fields[0].field_key).not.toBe(fields[1].field_key);
  expect(fields[2]).toMatchObject({display:'mg',label:'Prescription – Units',leaf_label:'Units'});
  expect(fields[3]).toMatchObject({display:'No',label:'Any reaction?'});
  await page.locator('input[name=med]').last().fill('C');
  expect((await snapshot()).at(-1)).toMatchObject({field_key:fields[1].field_key,value:'C'});

  await page.evaluate(forgottenKey=>{
    const w=window as any;
    w.__personalMemoryForgetFields('test',[forgottenKey]);
    w.events=[];
    const [first,second]=Array.from(document.querySelectorAll('input[name=med]')) as HTMLInputElement[];
    const extra=first!.parentElement!.cloneNode(true) as HTMLElement;
    extra.querySelector('input')!.value='D';
    first!.parentElement!.before(extra);
    second!.value='E';
  },fields[0].field_key);
  const inserted=await snapshot();
  expect(inserted.map((f:any)=>f.value)).toEqual(['D','E']);
  expect(inserted[1].field_key).toBe(fields[1].field_key);
  expect([fields[0].field_key,fields[1].field_key]).not.toContain(inserted[0].field_key);
  await page.evaluate(()=>{
    (window as any).events=[];
    const [extra,first,second]=Array.from(document.querySelectorAll('input[name=med]')) as HTMLInputElement[];
    extra!.parentElement!.remove();
    first!.parentElement!.before(second!.parentElement!);
    second!.value='F';
    first!.value='forgotten';
  });
  const removed=await snapshot();
  expect(removed).toMatchObject([
    {field_key:fields[1].field_key,value:'F'},
    {field_key:inserted[0].field_key,value:null,removed:true}
  ]);
  expect(await snapshot()).toEqual(removed);
});

test('groups uniquely identified repeated rows, retires removed rows, bounds legends and withholds forgotten groups',async({page})=>{
  await page.route('https://intake.example/**',route=>route.fulfill({contentType:'text/html',body:`
    <form><label>Medication<input id="med-0" name="med" value="A"></label>
    <label>Medication<input id="med-1" name="med" value="B"></label>
    <fieldset><legend>${'Reaction '.repeat(80)}</legend>
    <label><input type="radio" name="reaction" value="1" checked>Yes</label></fieldset></form>`}));
  await page.goto('https://intake.example/');
  await page.evaluate(()=>{
    const w=window as any;
    w.events=[];
    w.chrome??={};
    w.chrome.runtime={sendMessage:async(message:any)=>{
      if(message.type==='capture:get-context')return {bindingId:'test',frameId:0};
      w.events.push(...message.events);return {queued:true};
    }};
  });
  await page.addScriptTag({path:resolve('extension/capture.js')});
  const snapshot=()=>page.evaluate(async()=>{
    const w=window as any;
    await w.__personalMemorySnapshot();
    const events=w.events;w.events=[];return events;
  });
  const fields=await snapshot();
  expect(fields.map((f:any)=>f.value)).toEqual(['A','B','1']);
  for(const field of fields)expect(()=>FieldSchema.parse(field)).not.toThrow();
  expect(fields[0].field_key).not.toBe(fields[1].field_key);
  expect(fields[0].field_group).toBe(fields[1].field_group);
  await page.evaluate(()=>document.getElementById('med-1')!.closest('label')!.remove());
  expect(await snapshot()).toMatchObject([{field_key:fields[1].field_key,value:null,removed:true}]);
  // A remounted or edited row in a forgotten group may be the forgotten answer.
  await page.evaluate(group=>{
    (window as any).__personalMemoryForgetFields('test',[],[group]);
    const row=document.getElementById('med-0')!.closest('label')!,copy=row.cloneNode(true) as HTMLElement;
    copy.querySelector('input')!.id='med-1';copy.querySelector('input')!.value='Forgotten';
    row.after(copy);row.querySelector('input')!.value='A2';
  },fields[0].field_group);
  expect(await snapshot()).toEqual([]);
});

test('keeps a forgotten group when a row is remounted as a different control type',async({page})=>{
  await page.route('https://intake.example/**',route=>route.fulfill({contentType:'text/html',body:`
    <form><label id="row">Medication<input name="med" value="Aspirin"></label></form>`}));
  await page.goto('https://intake.example/');
  await page.evaluate(()=>{
    const w=window as any;
    w.events=[];
    w.chrome??={};
    w.chrome.runtime={sendMessage:async(message:any)=>{
      if(message.type==='capture:get-context')return {bindingId:'test',frameId:0};
      w.events.push(...message.events);return {queued:true};
    }};
  });
  await page.addScriptTag({path:resolve('extension/capture.js')});
  const snapshot=()=>page.evaluate(async()=>{
    const w=window as any;
    await w.__personalMemorySnapshot();
    const events=w.events;w.events=[];return events;
  });
  const [field]=await snapshot();
  await page.evaluate(group=>{
    (window as any).__personalMemoryForgetFields('test',[],[group]);
    document.getElementById('row')!.innerHTML='Medication<select name="med"><option value="asa">Aspirin</option></select>';
  },field.field_group);
  expect(await snapshot()).toEqual([]);
});

test('excludes controls inside a sensitive fieldset even when the leaf label is innocuous',async({page})=>{
  await page.route('https://intake.example/**',route=>route.fulfill({contentType:'text/html',body:`
    <form><fieldset><legend>Social Security Number</legend><label>First three digits<input name="ssn1" value="123"></label>
      <fieldset><legend>Identifier parts</legend><label>Middle two digits<input name="ssn2" value="45"></label></fieldset></fieldset>
    <fieldset><legend>Social Security Number</legend><div id="host"></div></fieldset>
    <label>Medication<input name="med" value="Aspirin"></label></form>`}));
  await page.goto('https://intake.example/');
  await page.evaluate(()=>{
    const w=window as any;
    w.events=[];
    w.chrome??={};
    w.chrome.runtime={sendMessage:async(message:any)=>{
      if(message.type==='capture:get-context')return {bindingId:'test',frameId:0};
      w.events.push(...message.events);return {queued:true};
    }};
  });
  // A control in a shadow root under the sensitive fieldset.
  await page.evaluate(()=>{document.getElementById('host')!.attachShadow({mode:'open'}).innerHTML='<label>Last four digits<input name="ssn3" value="6789"></label>';});
  await page.addScriptTag({path:resolve('extension/capture.js')});
  const events=await page.evaluate(async()=>{await (window as any).__personalMemorySnapshot();return (window as any).events;});
  expect(events.map((f:any)=>f.value)).toEqual(['Aspirin']);
});
