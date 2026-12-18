const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-appearance-fixture-'));
app.setPath('userData', profile);
process.on('exit', () => fs.rmSync(profile, { recursive: true, force: true }));
const base = process.env.MN_LIBRARY_FIXTURE_URL;
assert(base?.startsWith('http://127.0.0.1:'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1280, height: 900, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const errors = [];
  win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  win.webContents.on('render-process-gone', (_event, details) => errors.push(JSON.stringify(details)));
  const run = async code => {
    try { return await win.webContents.executeJavaScript(code, true); }
    catch (error) { throw Error(`${code}\n${error}\n${errors.join('\n')}`); }
  };
  const settle = () => run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))))');
  const until = async code => {
    for (let i = 0; i < 150; i++) { assert.deepEqual(errors, []); if (await run(code)) return; await new Promise(r => setTimeout(r, 30)); }
    throw Error(`Not ready: ${code}`);
  };
  const click = async label => { assert(await run(`(() => {const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b)return false;b.click();return true;})()`)); await settle(); };
  const screenshot = async name => {
    if (!process.env.MN_FIXTURE_RESULTS) return;
    fs.mkdirSync(process.env.MN_FIXTURE_RESULTS, { recursive: true });
    fs.writeFileSync(path.join(process.env.MN_FIXTURE_RESULTS, `appearance-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  await win.loadURL(base);
  await until('document.querySelectorAll(".meeting-row").length === 8');
  for (const dark of [false, true]) {
    await run(`document.documentElement.classList.toggle('dark',${dark})`);
    const theme = dark ? 'dark' : 'light';
    for (const view of ['library', 'actions', 'detail', 'weekly', 'settings', 'onboarding']) {
      if (view === 'detail') await run('window.setAutomaticVoice()');
      await run(`window.showView(${JSON.stringify(view)})`); await settle();
      await until('!!document.querySelector(".app-chrome,.app-view,.library-sidebar")');
      if (view === 'detail') {
        await until('document.body.innerText.includes("Overview")');
        await until('document.body.innerText.includes("Auto-matched · similarity 1.00")');
        await click('Private notes');
        const note = 'Confirm the revised date on Friday.';
        const editor = 'document.getElementById("personal-notes")';
        if (dark) {
          assert.equal(await run(`${editor}.value`), note, 'Saved personal notes reopen with the meeting');
        } else {
          await run(`Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(${editor}, ${JSON.stringify(note)});
            ${editor}.dispatchEvent(new Event('input', { bubbles: true }));`);
        }
        await run(`Array.from(document.querySelectorAll('.detail-inspector button[aria-expanded]')).find(b=>b.textContent.includes('Alice')).click()`);
        await click('Confirm this voice');
        await until('!document.body.innerText.includes("Auto-matched") && document.body.innerText.includes("Confirmed")');
        await run(`document.getElementById('detail-tab-transcript').click()`); await settle(); await until('document.body.innerText.includes("prototype is ready")');
        await run(`document.getElementById('detail-tab-actions').click()`); await settle(); await until('document.body.innerText.includes("Share the revised design")');
        await click('Private notes');
        assert.equal(await run(`${editor}.value`), note, 'Draft survives a shell refresh and tab switches');
        assert(await run(`(() => {
          const save = ${editor}.form.querySelector('button[type=submit]');
          const style = getComputedStyle(save);
          return style.fontSize === '13px' && parseFloat(style.paddingInlineStart) >= 12 &&
            parseFloat(style.paddingBlockStart) >= 6 && save.scrollWidth <= save.clientWidth;
        })()`), 'Save notes uses compact reader typography with space around the label');
        if (!dark) {
          await click('Save notes');
          await until('document.getElementById("personal-notes").form.querySelector("[role=status]").textContent === "Saved"');
        }
        await run(`document.getElementById('detail-tab-summary').click()`); await settle();
      }
      if (view === 'settings') { await click('Processing'); await until(`!!document.querySelector('[aria-label="Speech engine"]')`); }
      if (view === 'weekly') await until('document.body.innerText.includes("Saved report") && document.body.innerText.includes("Product quality")');
      if (view === 'actions') await until('document.body.innerText.includes("1 open action")');
      await screenshot(`${view}-${theme}`);
      win.setContentSize(780, 650); await settle();
      assert(await run('document.documentElement.scrollWidth <= innerWidth'), `${view}/${theme}: no horizontal overflow`);
      await screenshot(`${view}-${theme}-narrow`);
      win.setContentSize(1280, 900); await settle();
    }
  }
  await run('window.showView("library")'); await until('document.querySelectorAll(".meeting-row").length === 8');
  // Check actual navigation, disclosure and a real shared dialog.
  await click('Weekly'); await until('document.body.innerText.includes("Weekly summary")');
  await run('window.showView("library")'); await until('document.querySelectorAll(".meeting-row").length === 8');
  const group = 'document.querySelector("button[aria-controls=group-rows-00000000-0000-4000-8000-000000000001]")';
  await run(`${group}.click()`); await settle(); assert.equal(await run(`${group}.getAttribute('aria-expanded')`), 'false');
  await run(`${group}.click()`); await until('document.querySelectorAll(".meeting-row").length === 8');
  await click('New group'); await until('!!document.querySelector(".material-dialog")');
  assert(await run('!!document.querySelector("[role=dialog]").contains(document.activeElement)'));
  await screenshot('dialog-dark'); win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until('!document.querySelector(".material-dialog")');
  await run('document.querySelector(".record-command").click()');
  await until('!!document.querySelector(".material-popover")'); await screenshot('source-picker-dark');
  assert(await run(`(() => {const p=document.querySelector('.material-popover'),r=p.getBoundingClientRect();return p.contains(document.elementFromPoint(r.left+20,r.top+20));})()`), 'Source picker remains above Library content');
  await click('Cancel');
  await run(`document.querySelector('button[aria-label="Options for Product & design"]').click()`);
  await click('Pin group'); await until('document.body.innerText.includes("Pinned")');
  await run(`document.querySelector('button[aria-label="Options for Product & design"]').click()`);
  await click('Prepare next meeting'); await until('document.body.innerText.includes("When should we share the prototype?")');
  await screenshot('group-preparation-dark');
  await run('document.querySelector(".brief-disclosure summary").click()');
  await run('document.querySelector(".brief-editor .btn-primary").click()');
  await until('!!document.querySelector(".brief-editor textarea")');
  assert(await run('document.querySelector(".brief-editor textarea").value.includes("When should we share the prototype?")'));
  await screenshot('agenda-preview'); await click('Close');
  await click('Actions'); await until('document.body.innerText.includes("1 open action")');
  await click('Repeated commitments');
  await until('document.body.innerText.includes("Same task and owner")');
  await click('All commitments');
  await run('document.querySelector(".task-row input[type=checkbox]").click()');
  await until('document.body.innerText.includes("0 open actions")');
  await run('window.showView("library")'); await until('document.querySelectorAll(".meeting-row").length === 8');
  // Validate the fallback rather than assuming CSS media queries work.
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-reduced-transparency', value: 'reduce' }, { name: 'prefers-reduced-motion', value: 'reduce' },
    { name: 'prefers-contrast', value: 'more' },
  ] });
  await settle();
  assert.equal(await run('getComputedStyle(document.querySelector(".library-sidebar")).backdropFilter'), 'none');
  assert.equal(await run('getComputedStyle(document.querySelector(".library-sidebar")).backgroundColor.includes("rgba")'), false);
  // Force the CSS keyboard state in this hidden window. Actual keyboard
  // navigation/focus trapping is covered by the existing epic243 fixture.
  await win.webContents.debugger.sendCommand('DOM.enable');
  await win.webContents.debugger.sendCommand('CSS.enable');
  const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument');
  const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '.library-search' });
  await win.webContents.debugger.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['focus', 'focus-visible'] });
  assert.notEqual(await run('getComputedStyle(document.querySelector(".library-search")).outlineStyle'), 'none');
  await screenshot('reduced-effects-dark');
  win.webContents.debugger.detach();
  await run('localStorage.clear(); window.showView("workspace")');
  await until('!!document.querySelector(".library-workspace .reader-heading")');
  await until('document.body.innerText.includes("Overview")');
  for (const dark of [false, true]) {
    await run(`document.documentElement.classList.toggle('dark',${dark})`);
    await settle();
    await screenshot(dark ? 'workspace-dark' : 'workspace-light');
    assert(await run(`['.browser-main','.meeting-reader','.library-sidebar'].every(sel => {
      const el = document.querySelector(sel); return el.scrollWidth <= el.clientWidth + 1;
    })`), 'All three panes fit');
  }
  const tool = async label=>{
    await run(`[...document.querySelectorAll('.mn-tools button,.mn-sheet button,.library-sidebar button,.desk button')].find(b=>b.textContent.trim().startsWith("${label}")).click()`);
    await settle();
  };
  // Exercise Chromium's real media element with an in-memory, silent PCM file.
  await run(`(() => {
    const size=8000*2*40, bytes=new Uint8Array(44+size), header=new DataView(bytes.buffer);
    const label=(offset,s)=>bytes.set(new TextEncoder().encode(s),offset);
    label(0,'RIFF');header.setUint32(4,36+size,true);label(8,'WAVEfmt ');
    header.setUint32(16,16,true); header.setUint16(20,1,true); header.setUint16(22,1,true);
    header.setUint32(24,8000,true); header.setUint32(28,16000,true);
    header.setUint16(32,2,true); header.setUint16(34,16,true);
    label(36,'data');header.setUint32(40,size,true);
    const audio=document.querySelector('.audio-chrome audio');
    audio.muted=true;
    audio.src=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));
  })()`);
  await until('document.querySelector(".player-track input")?.max==="40"');
  await run('document.querySelector(".play-toggle").click()');
  await until('document.querySelector(".audio-chrome audio").currentTime>0');
  await run('document.querySelector(".play-toggle").click();document.querySelector(".speed").click()');
  await until('document.querySelector(".audio-chrome audio").paused && document.querySelector(".audio-chrome audio").playbackRate===1.25');
  await run(`(()=>{const seek=document.querySelector('.player-track input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(seek,'17');
    seek.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until('document.querySelector(".audio-chrome audio").currentTime===17 && document.querySelector(".audio-chrome audio").paused');
  await run(`document.querySelector('[aria-label="Back 15 seconds"]').click()`);
  await until('document.querySelector(".audio-chrome audio").currentTime===2');
  await run(`(()=>{const audio=document.querySelector('.audio-chrome audio');URL.revokeObjectURL(audio.src);audio.currentTime=0;})()`);
  const inputText = (selector,value) => run(`(() => {const el=document.querySelector('${selector}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'${value}');
    el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const closePalette = async()=>{
    await run('document.querySelector("[role=combobox]").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    await until('!document.querySelector("[role=dialog]")');
  };
  await run('window.resetActions();document.documentElement.classList.remove("dark")');
  await tool('Today');
  await until('document.querySelector(".prep-preview")?.innerText.includes("autumn release")');
  await settle();await screenshot('today');
  await tool('Customize');
  await run('document.querySelector(".today fieldset input").click()');
  await until('!document.querySelector(".today").innerText.includes("Up next")');
  await tool('Search my notes');
  await inputText('[role=combobox]','reminder');
  await until('document.body.innerText.includes("My private reminder")');
  assert(!await run('document.querySelector("[role=dialog]").innerText.includes("Shift+Enter")'));
  await run('document.querySelector("[role=combobox]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",shiftKey:true,bubbles:true}))');
  await click('All content');
  assert(await run('document.querySelector("[role=combobox]").value===""&&!window.sharedQueries.includes("reminder")'));
  await closePalette();
  await tool('People');
  await until('!!document.querySelector(".people-grid nav button:last-child")');
  await run('document.querySelector(".people-grid nav button:last-child").click()');
  await until('document.querySelector(".people-grid section")?.innerText.includes("Open commitments · 1")');
  await screenshot('people');
  await click('Search or ask');
  await inputText('[role=combobox]','What changed in the release plan?');
  await click('Ask');
  await until('document.body.innerText.includes("Two meetings with Bob")');
  assert(await run('window.askedWith.facets.speakerId==="bob"'));
  await screenshot('ask');
  await closePalette();
  await tool('Collections');
  await click('New collection');
  await inputText('[role=combobox]','autumn');
  await inputText('[aria-label="Saved filter name"]','Autumn release');
  await click('Save collection');
  await closePalette();
  await until('document.querySelector(".desk")?.innerText.includes("Autumn release")');
  await screenshot('collections');
  await run('document.querySelector(".desk div > .collection-row").click()');
  await until('document.querySelector("[role=option]")?.innerText.includes("0:17")');
  await screenshot('search');
  await run('Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Ask this meeting…").click()');
  await inputText('[aria-label="Question for selected meetings"]','What changed?');
  await click('Ask');
  await until('!!window.askedWith.meetingIds?.length');
  assert.equal(await run('document.querySelector("[role=combobox]").value'), 'autumn');
  await click('Back to results');
  await run('document.querySelector("[role=combobox]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",metaKey:true,bubbles:true}))');
  await until('!!document.querySelector(".library-workspace .reader-heading")');
  await until('document.querySelector("#detail-tab-transcript")?.getAttribute("aria-selected")==="true"');
  await run('document.querySelector("#detail-tab-summary").click()');
  await settle();
  await run('window.dispatchEvent(new KeyboardEvent("keydown",{key:"B",code:"KeyB",shiftKey:true,metaKey:true,bubbles:true}))');
  await until('document.querySelector(".timeline-toggle").textContent.includes("Timeline · 1")');
  await tool('Timeline');
  await until('document.querySelectorAll(".mn-wave rect").length===257');
  await until('document.querySelector(".mn-sheet").innerText.includes("autumn release")');
  await screenshot('timeline');
  await tool('Close');
  await tool('Review');
  await until('!!document.querySelector(".mn-decision")');
  await tool('Confirm');
  await until('document.querySelector(".mn-decision .mn-tag")?.textContent==="Confirmed"');
  assert(await run(`document.querySelector('.reader-panel') && document.querySelector('.reader-panel').getBoundingClientRect().left>=document.querySelector('.meeting-reader').getBoundingClientRect().right-1`),'Inspector preserves the reading area');
  assert(await run(`document.querySelector('.meeting-reader .quote-time')?.textContent==='02:12'`),'Only exact quotes get playback links');
  await screenshot('meeting-review');
  await tool('Guide me through review →');
  await until('!!document.querySelector(".reader-panel progress")');
  await tool('Show full review');
  await tool('Edit');
  await until('!!document.querySelector(".reader-panel .action-editor")');
  await run(`(()=>{const field=document.querySelector('.reader-panel input[aria-label="Due date"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'2026-10-16');
    field.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await tool('Save');
  await until('document.querySelector(".reader-panel")?.innerText.includes("2026-10-16")');
  await tool('Mark reviewed');
  await until('document.querySelector(".mn-tools").innerText.includes("Reviewed")');
  await tool('Follow-up');
  await until('document.querySelector(".mn-sheet textarea")?.value.includes("Keep expandable")');
  await run(`(()=>{const field=document.querySelector('.mn-sheet textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,field.value+'\\nCheck with Alice.');
    field.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await until('document.querySelector(".draft-state")?.innerText.includes("Saved on this Mac")');
  await tool('Close');
  await tool('Follow-up');
  await until('document.querySelector(".mn-sheet textarea")?.value.includes("Check with Alice.")');
  await tool('Preview');
  await until('!!document.querySelector(".mn-preview")');
  await screenshot('follow-up');
  await tool('Close');
  for (const page of ['Actions','Weekly','Settings','Library']) {
    await run(`[...document.querySelectorAll(".library-sidebar button")].find(b=>b.textContent.trim()==="${page}").click()`);
    await until(`document.querySelector('.library-sidebar [aria-current=page]')?.textContent.trim()==="${page}"`);
    await settle();
    if (page!=='Library') {
      assert(await run(`!!document.querySelector(".library-workspace[data-layout=section]") &&
        ![...document.querySelectorAll(".primary-nav,.browser-main")].some(el=>el.getClientRects().length)`));
      await screenshot('workspace-'+page.toLowerCase());
    }
  }
  await run('document.querySelector(".meeting-row").click()');
  await until('!!document.querySelector(".library-workspace .reader-heading")');
  for (const pane of ['Sidebar','Meeting list']) {
    const divider = `document.querySelector('[role=separator][aria-label="${pane} width"]')`;
    const width = `Number(${divider}.getAttribute("aria-valuenow"))`;
    const before = await run(width);
    await run(`${divider}.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))`);
    await until(`${width} > ${before}`);
    await run(`${divider}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))`);
    await until(`${width} === ${before}`);
  }
  const toggleFocus = () => run('document.querySelector(".focus-toggle").click()');
  await toggleFocus();
  await until('!!document.querySelector(".library-workspace[data-layout=focus]") && !document.querySelector(".library-sidebar").getClientRects().length');
  for (const width of [1024,1080,1280]) {
    win.setContentSize(width, 800); await settle();
    await run('window.dispatchEvent(new KeyboardEvent("keydown",{key:"r",metaKey:true,bubbles:true}))');
    await until('!!document.querySelector(".material-popover")');
    assert(await run('(()=>{const r=document.querySelector(".material-popover").getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})()'));
    await click('Cancel');
  }
  win.setContentSize(1280, 900); await settle();
  const closeFind = async () => {
    await run('document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true}))');
    await until('!document.querySelector(".correction-dialog")');
  };
  const setField = async (selector, value) => {
    await run(`(() => {
      const field = document.querySelector('${selector}');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${value}');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await settle();
  };
  const draft = "document.querySelector('#detail-tabpanel textarea:not(#personal-notes)')";
  const find = "document.querySelector('.correction-fields input')";
  const replaceField = '.correction-fields label:last-child input';
  const primary = "document.querySelector('.correction-dialog footer .btn-primary')";
  await run(`document.querySelector('[aria-label="Notes mode"] button:nth-child(2)').click()`);
  await until('!!document.querySelector(".rich-editor .ProseMirror p")');
  await run(`(() => {
    const p=document.querySelector('.rich-editor .ProseMirror p');
    p.parentElement.focus();
    const range=document.createRange();
    range.selectNodeContents(p);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  })()`);
  await settle();
  await run('document.querySelector("[data-format=bold]").click()');
  await until('!!document.querySelector(".rich-editor p strong")');
  await settle();
  await screenshot('rich-focus');
  await run('document.querySelector("button[aria-label=Export]").click()');
  await until('document.body.innerText.includes("Use last saved version")');
  await click('Use last saved version');
  await until('document.body.innerText.includes("Use unsaved edits")');
  await screenshot('export-saved-preview');
  const presetSelector = `document.querySelector('select[aria-label="Document preset"]')`;
  await run(`(() => { const control = ${presetSelector}; control.value = 'decisions';
    control.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await until(`document.querySelector('[aria-label="Content preview"]')?.innerText.includes('Keep expandable') &&
    !document.querySelector('[aria-label="Content preview"]').innerText.includes('Overview') &&
    !document.querySelector('section[aria-label="Action items"]')`);
  await until(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Save as default')`);
  await click('Save as default');
  await click('Cancel');
  await run('document.querySelector("button[aria-label=Export]").click()');
  await until(`${presetSelector}?.value === 'decisions'`);
  await run(`(() => { const control = ${presetSelector}; control.value = 'internal';
    control.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await until(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Save as default')`);
  await click('Save as default');
  await click('Cancel');
  await run(`document.querySelector('[aria-label="Editing format"] button:nth-child(2)').click()`);
  await until(`!!${draft}?.value.includes("**The team reviewed")`);
  await click('Revert');
  await until(`!${draft}.value.includes("**The team reviewed")`);
  const table = '| Name | Task |\\n| --- | --- |\\n| Ada | Review |';
  await run(`(() => {
    const area=${draft};
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(area,"${table}");
    area.dispatchEvent(new Event("input",{bubbles:true}));
  })()`);
  await settle();
  await run(`document.querySelector('[aria-label="Editing format"] button').click()`);
  await until('document.body.innerText.includes("best preserved in Markdown")');
  assert(await run(`${draft}.value.includes("| Ada | Review |")`));
  await click('Revert');
  await toggleFocus();
  await until('!!document.querySelector(".library-workspace[data-layout=browse]")');
  await run(`(() => {
    const area = ${draft}, at = area.value.lastIndexOf('design');
    area.focus();
    area.setSelectionRange(at,at+6);
    area.dispatchEvent(new KeyboardEvent('keydown',{key:'f',code:'KeyF',metaKey:true,bubbles:true}));
  })()`);
  await until(`${find}?.value === 'design'`);
  assert(await run(`document.activeElement === document.querySelector('${replaceField}')`));
  await setField(replaceField,'layout');
  await until(`${primary}?.disabled === false`);
  await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true}))`);
  await until(`${draft}.value.includes("revised layout for feedback")`);
  assert(await run(`${draft}.value.includes("revised design on Friday")`));
  await until(`document.querySelector('.correction-notice button')?.disabled === false`);
  await run(`document.querySelector('.correction-notice button').click()`);
  await until(`${draft}.value.includes("revised design for feedback")`);
  await closeFind();
  await run(`document.querySelector('[aria-label="Notes mode"] button').click()`);
  await settle();
  await run(`document.querySelector('#detail-tab-actions').click()`);await settle();
  await click('Review tasks from notes…');
  await until('!!document.querySelector("[role=dialog] input[type=checkbox]")');
  await screenshot('action-review');
  await click('Apply selected (1)');
  await until('window.reviewApplied && !document.querySelector("[role=dialog]")');
  await run(`document.querySelector('#detail-tab-transcript').click()`);
  await until(`!!document.querySelector('[aria-label="Find in full transcript"]')`);
  await setField('[aria-label="Find in full transcript"]','autumn');
  await run("document.querySelector('#detail-tabpanel .find-replace-trigger').click()");
  await until(`${find}?.value === 'autumn'`);
  assert(await run(`document.activeElement === document.querySelector('${replaceField}')`));
  await setField(replaceField,'fall');
  await until('document.querySelectorAll(".correction-row ins").length === 2');
  assert(await run(`![...document.querySelectorAll('.correction-context')].some(row => row.textContent.includes('##'))`));
  await screenshot('find-replace-dark');
  await run('document.documentElement.classList.remove("dark")');
  await settle();
  assert(await run(`document.querySelector('.meeting-reader').getBoundingClientRect().right<=document.querySelector('.correction-dialog').getBoundingClientRect().left+1`),'Source stays visible beside corrections');
  assert(await run(`CSS.highlights.get('correction-preview')?.size>0`),'Visible transcript matches are highlighted');
  await screenshot('find-replace');
  await run('document.querySelector(".correction-layout").click()');
  await until('!document.querySelector(".compare-source")');
  await closeFind();
  await run(`document.querySelector('#detail-tab-summary').click();document.documentElement.classList.add('dark')`);
  await settle();
  await run(`document.querySelector('.meeting-row').focus();
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  await until(`document.querySelector('.reader-heading h1')?.textContent.includes('Weekly product sync')`);
  await run(`document.querySelector('.sidebar-groups button').click()`);
  await until('document.querySelectorAll(".meeting-row").length === 6');
  await click('Filter');
  await until(`!!document.querySelector('select[aria-label="Sort meetings"]')`);
  await screenshot('workspace-filters');
  await run(`document.querySelector('.browser-main [data-search-filters] summary').click()`);
  await until(`document.querySelector('.browser-main input[type=date]')?.getClientRects().length > 0`);
  await run(`document.querySelector('.browser-main [data-search-filters] summary').click()`);

  await run('window.dispatchEvent(new KeyboardEvent("keydown",{key:"k",metaKey:true,bubbles:true}))');
  await until('document.body.innerText.includes("Search everywhere")');
  await click('Search everywhere');
  await until('!document.body.innerText.includes("Search everywhere")');
  await closePalette();
  await click('Filter');
  await until('document.querySelectorAll(".meeting-row").length > 0');
  await run(`document.querySelector('#detail-tab-personal').click()`);
  await settle();
  await run(`const editor = document.querySelector('#personal-notes');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, 'A draft');
    editor.dispatchEvent(new Event('input', { bubbles: true }));`);
  await until(`document.body.innerText.includes('Unsaved edits')`);
  await settle();
  await screenshot('personal-notes-workspace');
  assert.equal(await run("window.dispatchEvent(new Event('beforeunload', {cancelable:true}))"), false);
  await run(`[...document.querySelectorAll('.meeting-row')].find(row=>!row.innerText.includes('Weekly product sync')).click()`);
  await until(`document.body.innerText.includes('Discard unsaved notes?')`);
  await run(`Array.from(document.querySelectorAll('[role=dialog] button')).find(b=>b.textContent==='Cancel').click()`);
  await settle();
  await run('window.originalEditor=document.querySelector("#personal-notes"); void 0');
  for (const width of [900,1024,1079,1080,1280]) {
    win.setContentSize(width, 710); await settle();
    const layout = width < 1080 ? 'reader' : 'browse';
    await until(`!!document.querySelector(".library-workspace[data-layout=${layout}] .library-sidebar")`);
    assert(await run('!document.querySelector(".primary-nav") && window.originalEditor === document.querySelector("#personal-notes")'));
    assert.equal(await run('window.originalEditor.value'), 'A draft');
    assert(await run('document.documentElement.scrollWidth <= innerWidth'));
    if (width === 900) await screenshot('workspace-narrow-draft');
  }
  assert.deepEqual(await run('window.fixture'), { captures: 0, preparations: 0, confirmations: 2 });
  assert.deepEqual(errors, []);
  console.log('APPEARANCE PASS: Today, People, collections, scoped answers, private search, light/dark, desktop/narrow, Actions completion, group pin/preparation, detail tabs, navigation/disclosure/dialog/source picker, focus and opaque/reduced-effects fallback; no capture or setup.');
  win.destroy(); app.quit();
}).catch(error => { console.error(error); app.exit(1); });
