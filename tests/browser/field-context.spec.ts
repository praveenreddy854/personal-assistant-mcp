import { test,expect } from '@playwright/test';
import { resolve } from 'node:path';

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
  expect(fields[2]).toMatchObject({display:'mg',label:'Prescription – Units'});
  expect(fields[3]).toMatchObject({display:'No',label:'Any reaction?'});
  await page.locator('input[name=med]').last().fill('C');
  expect((await snapshot()).at(-1)).toMatchObject({field_key:fields[1].field_key,value:'C'});
});
