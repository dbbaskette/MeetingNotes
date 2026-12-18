const {app, BrowserWindow} = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-processing-fixture-'));
app.setPath('userData', profile);
process.on('exit', () => fs.rmSync(profile, {recursive: true, force: true}));
const base = process.env.MN_LIBRARY_FIXTURE_URL;
assert(base?.startsWith('http://127.0.0.1:'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({show: false, width: 900, height: 600,
    webPreferences: {contextIsolation: true, nodeIntegration: false, backgroundThrottling: false}});
  const errors = [];
  win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  const run = code => win.webContents.executeJavaScript(code, true).catch(error => { throw new Error(`${code}: ${error.message}\nRenderer errors: ${errors.join('\n')}`); });
  const settle = () => run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))))');
  const until = async code => {
    for (let i = 0; i < 200; i++) {
      assert.deepEqual(errors, [], 'No renderer crashes or React errors');
      if (await run(code)) return;
      await new Promise(r => setTimeout(r, 20));
    }
    throw new Error(`Not ready: ${code}\n${await run('document.body.innerText')}`);
  };
  const button = label => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
  const scroller = `document.querySelector('[aria-label="Meeting library"]')`;
  const progressRow = `document.querySelector('[role=button][aria-label="Open Synthetic meeting 1"]')`;
  const showFirstRows = async () => {
    await run(`(() => { const scroll=document.querySelector('[aria-label="Meeting library"]'); const rows=document.querySelector('#group-rows-ungrouped') ?? scroll.querySelector('section > div .relative'); scroll.scrollTop += rows.getBoundingClientRect().top-scroll.getBoundingClientRect().top; })()`);
    await settle();
  };
  await win.loadURL(base + '?startup&processing');
  await until('!!window.fixture && document.querySelectorAll("section [aria-controls^=group-rows-][aria-expanded=true]").length === 3');
  await settle();
  await run('window.fixture.selection.getState().toggle("selection-1"); window.fixture.selection.getState().toggle("selection-12")');
  await until(`!!${button('Process (1)')}`);
  await run(`${button('Process (1)')}.click()`);
  await settle();
  await until('window.fixture.calls.process.length === 1 && !window.fixture.selection.getState().busy');
  assert.equal(await run('!!document.querySelector("[aria-modal=true]")'), false, 'Processing never opens a blocking dialog');
  assert.equal(await run('document.body.innerText.includes("Processing 1 recording")'), false, 'Inline queue status is not repeated in a success popup');
  await showFirstRows();
  await until(`!!${progressRow}`);
  assert.ok(await run(`(() => { const row=${progressRow}, rect=row.getBoundingClientRect(); return row.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)); })()`), 'A visible processing row receives the click, not an overlay');
  await run(`${progressRow}.click()`);
  assert.deepEqual(await run('window.fixture.calls.opened'), ['selection-1'], 'Processing row opens despite another selected meeting');
  assert.deepEqual(await run('[...window.fixture.selection.getState().selected]'), ['selection-12']);
  await run(`${progressRow}.querySelector('[role=checkbox]').click()`);
  assert.deepEqual(await run('[...window.fixture.selection.getState().selected].sort()'), ['selection-1', 'selection-12'], 'Processing checkboxes remain explicitly selectable');
  await run(`${progressRow}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  assert.equal(await run('window.fixture.calls.opened.length'), 2, 'Enter opens progress rather than toggling it');
  await run(`${progressRow}.querySelector('[role=checkbox]').click()`);
  for (const view of ['Organized', 'All meetings']) {
    await run(`${button(view)}.click()`); await settle();
    for (const [width, height, zoom] of [[900,600,1], [1100,700,1.25], [1440,1000,1]]) {
      win.setSize(width, height); win.webContents.setZoomFactor(zoom); await settle();
      assert.equal(await run(`document.documentElement.scrollHeight > innerHeight + 1`), false, 'Library does not spill outside its window');
      assert.equal(await run(`[...document.querySelectorAll('div')].filter(el=>getComputedStyle(el).overflowY==='auto' && el.scrollHeight>el.clientHeight+1).length`), 1, 'Inbox and Library use one scroll surface');
      await run(`${scroller}.scrollTop = 1700`); await settle();
      const top = await run(`${scroller}.scrollTop`);
      assert.ok(top > 1000);
      await run('window.fixture.pushStage()'); await settle();
      assert.equal(await run(`${scroller}.scrollTop`), top, 'Pipeline refresh preserves scroll');
      assert.ok(await run('document.querySelectorAll("[role=button][aria-label^=Open]").length < 80'), 'Virtualization remains bounded');
      await run(`${scroller}.scrollTop = 0`); await settle();
    }
  }
  // Routine feedback auto-clears, never sets inert or captures keyboard focus.
  await run(`${button('Pause after current')}.click()`); await settle();
  assert.ok(await run('document.body.innerText.includes("Queue paused")'));
  assert.equal(await run('document.querySelector("#root").inert'), false);
  assert.equal(await run('!!document.querySelector("[aria-modal=true]")'), false);
  await run(`${button('Resume')}.click()`); await settle();
  await until('!document.body.innerText.includes("Queue paused")');
  // A slow queue acknowledgement must neither lock navigation nor send twice.
  await run('window.fixture.selection.getState().clear(); window.fixture.selection.getState().toggle("selection-2"); window.fixture.holdQueue()');
  await until(`!!${button('Process (1)')}`);
  await run(`${button('Process (1)')}.click(); ${button('Process (1)')}.click()`);
  await until('window.fixture.calls.process.length === 2');
  assert.equal(await run('!!document.querySelector("[aria-modal=true]")'), false);
  await showFirstRows();
  await until(`!!${progressRow}`);
  await run(`${progressRow}.click()`);
  assert.equal(await run('window.fixture.calls.opened.length'), 3);
  await run('window.fixture.finishQueue()');
  await until('!window.fixture.selection.getState().busy');
  // Queue rejection leaves the selection retryable, and its message expires.
  await run('window.fixture.selection.getState().toggle("selection-3"); window.fixture.rejectQueue()');
  await until(`!!${button('Process (1)')}`);
  await run(`${button('Process (1)')}.click()`);
  await until('!window.fixture.selection.getState().busy && document.body.innerText.includes("not queued; still selected for retry")');
  assert.deepEqual(await run('[...window.fixture.selection.getState().selected]'), ['selection-3']);
  await until('!document.body.innerText.includes("not queued; still selected for retry")');
  // Starting from Needs attention also relies only on the inline queue status.
  await run(`${scroller}.scrollTop=0; document.querySelector('[aria-label="Process: Synthetic meeting 4"]').click()`);
  const openCard = `document.querySelector('[aria-label="Processing queue"] button[aria-label^="Open "]')`;
  await until(`${openCard}?.textContent.includes('Synthetic meeting 4')`);
  await run(`${openCard}.click()`);
  assert.equal(await run('window.fixture.calls.opened.at(-1)'), 'selection-4');
  assert.deepEqual(await run('[...window.fixture.selection.getState().selected]'), ['selection-3']);
  assert.equal(await run('document.body.innerText.includes("Meeting added to the processing queue")'), false);
  await showFirstRows();
  if (process.env.MN_FIXTURE_RESULTS) fs.writeFileSync(path.join(process.env.MN_FIXTURE_RESULTS, 'processing-after.png'), (await win.webContents.capturePage()).toPNG());
  await win.loadURL(base + '?startup&processing&live');
  const stopButton = `[...document.querySelectorAll('button')].find(button=>button.textContent.trim().endsWith('Stop'))`;
  await until(`!!${stopButton} && document.querySelectorAll('section [aria-controls^=group-rows-][aria-expanded=true]').length === 3`);
  await run(`${scroller}.scrollTop=1700`); await settle();
  assert.ok(await run(`(() => { const stop=${stopButton}, rect=stop.getBoundingClientRect(); return rect.top>=0 && rect.bottom<innerHeight && stop.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)); })()`), 'Capture Stop remains reachable while meetings scroll');
  assert.equal(await run(`document.documentElement.scrollHeight > innerHeight + 1`), false);
  // Match the three-pane Library, including the user's minimum list width.
  win.setSize(1280, 900);
  await win.loadURL(new URL('appearance.html', base).href);
  await until('!!window.showView');
  await run('localStorage.clear();window.showView("workspace")');
  await until('!!document.querySelector(".library-workspace .reader-heading")');
  const click = async label => { await run(`${button(label)}.click()`); await settle(); };
  const card = `document.querySelector('[aria-label="Processing queue"]')`;
  const options = `document.querySelector('.detail-chrome button[title="Processing options"]')`;
  for (const confirm of [false, true]) {
    await until(`!!${options}`);
    await run(`${options}.click()`); await settle();
    await click('Summarize with…');
    await until(`!!${button('Use Codex')} && !${button('Use Codex')}.disabled`);
    assert.equal(await run(`${button('Use Claude Code')}.disabled`), true);
    await click('Use Codex');
    await until('document.body.innerText.includes("OpenAI") && document.body.innerText.includes("speaker-labeled transcript")');
    assert.deepEqual(await run('window.queueTest.calls.subscriptions'), []);
    await click(confirm ? 'Summarize with Codex' : 'Cancel');
  }
  assert.deepEqual(await run('window.queueTest.calls.subscriptions'), [['design-0', 'codex', true]]);
  await run(`${options}.click()`); await settle();
  await until('document.body.innerText.includes("Notes: Codex")');
  await run(`${options}.click()`); await settle();
  await run('window.queueTest.start()');
  await until(`${card}?.innerText.includes('Customer feedback') && ${card}.innerText.includes('62% of audio')`);
  await run(`${card}.scrollIntoView({block:'start'})`);
  for (const [width,dark] of [[312,false],[380,true]]) {
    await run(`document.querySelector('.library-workspace').style.setProperty('--list-size','${width}px');document.documentElement.classList.toggle('dark',${dark})`);
    await settle();
    if (process.env.MN_FIXTURE_RESULTS) fs.writeFileSync(path.join(process.env.MN_FIXTURE_RESULTS, 'processing-'+width+'.png'), (await win.webContents.capturePage()).toPNG());
    assert(await run(`(() => {
      const card = ${card}, [open,queued,pause,cancel] = card.querySelectorAll('button');
      const buttons = [queued,pause,cancel].map(b=>b.getBoundingClientRect());
      return card.scrollWidth <= card.clientWidth + 1 && open.clientWidth >= card.clientWidth - 1 &&
        buttons.every(r => r.top >= open.getBoundingClientRect().bottom && r.height >= 28) &&
        buttons.every((a,i)=>buttons.slice(i+1).every(b=>a.right<=b.left || a.bottom<=b.top))
    })()`),'Meeting title gets its own row and controls fit without overlapping');
  }
  await run(`${card}.querySelector('button').click()`);
  await until(`document.querySelector('.reader-heading h1')?.textContent.includes('Customer feedback')`);
  if (process.env.MN_FIXTURE_RESULTS) fs.writeFileSync(path.join(process.env.MN_FIXTURE_RESULTS, 'processing-reader.png'), (await win.webContents.capturePage()).toPNG());
  await run('window.queueTest.summarize()');
  await until(`${card}.innerText.includes('Summarizing') && !${card}.innerText.includes('% of audio')`);
  await click('1 queued');
  await until(`${card}.innerText.includes('Release readiness')`);
  await click('Clear queue…');
  assert.equal(await run('window.queueTest.calls.clear'),0);
  await click('Keep queued');
  await click('Clear queue…');
  await click('Clear queue');
  assert.equal(await run('window.queueTest.calls.clear'),1);
  assert(await run(`${card}.innerText.includes('Customer feedback')`));
  for (const which of ['detail','card','bar']) {
    if (which === 'card') {
      await run(`[...document.querySelectorAll('.meeting-row')].find(r=>r.innerText.includes('Weekly product sync')).click()`);
    }
    if (which === 'bar') await run('document.querySelector(".focus-toggle").click()');
    const trigger = `document.querySelector('[data-stop-processing="${which}"]')`;
    await until(`${trigger}?.getClientRects().length && [...document.querySelectorAll('[data-stop-processing]')].filter(b=>b.getClientRects().length).length===1`);
    await run(`${trigger}.focus(); ${trigger}.click()`);
    await until(`document.activeElement.textContent==='Keep processing'`);
    assert(await run(`document.querySelector('[aria-modal=true]').innerText.includes('Customer feedback')`));
    await run(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await until(`!document.querySelector('[aria-modal=true]')`);
    assert.deepEqual(await run('window.queueTest.calls.cancel'),[]);
  }
  await run('document.querySelector(".focus-toggle").click()');
  await run(`${card}.querySelector('button').click()`);
  await until(`!!document.querySelector('[data-stop-processing=detail]')`);
  await run(`document.querySelector('[data-stop-processing=detail]').click()`);
  await run(`window.queueTest.publish({currentId:'design-2',speechWork:undefined})`);
  await until(`!document.querySelector('[aria-modal=true]') && ${card}.innerText.includes('Release readiness')`);
  assert.deepEqual(await run('window.queueTest.calls.cancel'),[],'An old confirmation cannot cancel the next run');
  assert.equal(await run(`!!document.querySelector('[data-stop-processing=detail]')`), false, 'Detail drops stale cancellation when another meeting starts');
  await run(`${card}.querySelector('[data-stop-processing=card]').click()`);
  await click('Stop processing');
  assert.deepEqual(await run('window.queueTest.calls.cancel'),['design-2']);
  assert(await run(`${card}.querySelector('[aria-haspopup=dialog]').disabled`));
  await run('window.queueTest.release()');
  await run(`window.queueTest.publish({currentId:null, cancelling:false, paused:true, queueLength:1, queueIds:['design-1']})`);
  await until(`${card}.innerText.includes('Resume') && !${card}.querySelector('[aria-label^=Open], [aria-haspopup=dialog]')`);
  await run('window.queueTest.start()');
  await until(`${card}.innerText.includes('Customer feedback')`);
  await click('1 queued');
  await until(`!!${card}.querySelector('ol button')`);
  await run(`${card}.querySelector('ol button').click()`);
  await until(`!!${button('Remove from queue…')}`);
  await click('Remove from queue…');
  await until(`document.activeElement.textContent==='Keep queued'`);
  await click('Remove from queue');
  await until(`!!${button('Process recording')} && !${card}.innerText.includes('queued')`);
  assert.deepEqual(await run('window.queueTest.calls.cancel'), ['design-2', 'design-2']);
  assert(await run(`${card}.innerText.includes('Customer feedback')`), 'Removing a waiting meeting leaves the active one alone');
  await run(`${card}.querySelector('button').click()`);
  await until(`!!document.querySelector('[data-stop-processing=detail]')`);
  await run(`document.querySelector('.detail-chrome button[aria-label^="Actions for"]').click()`);
  await until(`!!${button('Delete…')}`);
  await click('Delete…');
  await until(`!!${button('Stop and delete')}`);
  await click('Stop and delete');
  assert.deepEqual(await run('window.queueTest.calls.cancel'), ['design-2', 'design-2', 'design-1']);
  assert.deepEqual(await run('window.queueTest.calls.deleted'), [], 'Deletion waits for the active worker');
  await run('window.queueTest.release()');
  await until('window.queueTest.calls.deleted.length===1');
  assert.deepEqual(await run('window.queueTest.calls.deleted'), ['design-1']);
  console.log('PROCESSING PASS: no blocking/redundant popup, processing rows open with selection, single scroll at three sizes/zoom in both views, stable refresh, bounded rows, slow/failed queue and auto-clearing feedback');
  win.destroy(); app.quit();
}).catch(error => {console.error(error); app.exit(1);});
