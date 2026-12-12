const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-terminology-fixture-'));
app.setPath('userData', profile);
process.on('exit', () => fs.rmSync(profile, { recursive: true, force: true }));
const base = process.env.MN_LIBRARY_FIXTURE_URL;
assert(base?.startsWith('http://127.0.0.1:'));
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      width: 1050,
      height: 900,
      webPreferences: { contextIsolation: true, backgroundThrottling: false },
    });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 3) errors.push(message);
    });
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const until = async (expression) => {
      for (let i = 0; i < 100; i++) {
        if (await run(expression)) return;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error(expression);
    };
    const settle = () =>
      run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))');
    const click = (text) =>
      run(
        `Array.from(document.querySelectorAll('button')).find(b => b.textContent === ${JSON.stringify(text)}).click()`,
      );
    await win.loadURL(base);
    const dialog = 'document.querySelector("[aria-label=\\"Find and replace\\"]")';
    const field = (i) => `document.querySelectorAll('.correction-fields input')[${i}]`;
    const type = async (i, value) => {
      await run(`(() => { const input = ${field(i)};
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,${JSON.stringify(value)});
        input.dispatchEvent(new Event("input",{bubbles:true})); })()`);
      await settle();
    };
    const rows = 'document.querySelectorAll(".correction-row").length';
    const capture = async (name) => {
      if (!process.env.MN_FIXTURE_RESULTS) return;
      fs.mkdirSync(process.env.MN_FIXTURE_RESULTS, { recursive: true });
      await settle();
      fs.writeFileSync(
        path.join(process.env.MN_FIXTURE_RESULTS, name + '.png'),
        (await win.webContents.capturePage()).toPNG(),
      );
    };
    await until('!!document.querySelector(".find-replace-trigger")');
    const block = 'document.querySelector("[aria-label=\\"Unsaved summary edits\\"]")';
    await run(`${block}.click()`);
    await settle();
    assert(await run('document.querySelector(".find-replace-trigger").disabled'));
    await run(`${block}.click()`);
    await settle();
    await click('Find & Replace');
    await until(`!!${dialog} && document.activeElement === ${field(0)}`);
    await type(0, 'Salsa');
    await until(`${rows} === 3`);
    assert(await run('document.querySelector(".correction-dialog footer .btn-primary").disabled'));
    await type(1, 'SLSA');
    await until('document.body.innerText.includes("Replace all (3)")');
    await run(`${field(1)}.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))`);
    await until('document.body.innerText.includes("2 of 3")');
    await capture('unified-terminology');
    await run('document.documentElement.classList.add("dark")');
    win.setContentSize(680, 620);
    await new Promise((r) => setTimeout(r, 250));
    await capture('corrections-dark');
    assert(
      await run(
        `document.querySelector('.correction-dialog').scrollWidth <= document.querySelector('.correction-dialog').clientWidth`,
      ),
    );
    win.setContentSize(1050, 900);
    await run('document.documentElement.classList.remove("dark")');
    const scope = (index) =>
      run(`document.querySelectorAll('[aria-label="Search in"] button')[${index}].click()`);
    await scope(1);
    await until(`${rows} === 1`);
    await scope(2);
    await until(`${rows} === 2`);
    await scope(0);
    await until(`${rows} === 3`);
    const toggleNotes = () => run(`document.querySelector('[aria-label="Include Notes match 3"]').click()`);
    await toggleNotes();
    await until('document.body.innerText.includes("Replace selected (2)")');
    await toggleNotes();
    await until('document.body.innerText.includes("Replace all (3)")');
    await type(0, 'Missing');
    assert.equal(await run(rows), 0);
    await until('document.body.innerText.includes("No matches.")');
    await type(0, 'Salsa');
    await until(`${rows} === 3`);
    await run('window.fixture.fail=true');
    await click('Replace all (3)');
    await until('document.body.innerText.includes("Text changed. Preview again.")');
    assert.equal(await run('window.fixture.commits.length'), 0);
    assert(await run('document.querySelector(".correction-dialog footer .btn-primary").disabled'));
    await run('window.fixture.fail=false');
    await click('Refresh matches');
    await until(`${rows} === 3`);
    await click('Replace all (3)');
    await until('document.body.innerText.includes("Remember…")');
    await click('Remember…');
    await until('document.body.innerText.includes("Remember this correction?")');
    assert.equal(await run('window.fixture.commits.length'), 1);
    assert.deepEqual(await run('window.fixture.commits[0].keys'), [
      'transcript/0',
      'transcript/1',
      'summary/0',
    ]);
    assert.equal(await run('window.fixture.commits[0].artifact'), 'meeting');
    assert.equal(
      await run(
        'Array.from(document.querySelectorAll("[aria-label=\\"Remember terminology\\"] input[type=checkbox]")).at(-1).checked',
      ),
      false,
    );
    await click('Remember');
    await until('window.fixture.remembers.length === 1');
    await settle();
    assert.equal(await run('window.fixture.remembers[0].mode'), 'suggest');
    assert.equal(await run('window.fixture.remembers[0].groupId'), 'engineering');
    assert.equal(
      await run('window.fixture.commits.length'),
      1,
      'Remember does not perform another replacement',
    );
    await click('History');
    await until('document.body.innerText.includes("1 in Notes and 2 in Transcript")');
    await settle();
    assert.equal(
      await run(
        'Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Undo").length',
      ),
      1,
    );
    await click('Undo');
    await until('window.fixture.undos.length === 1');
    assert.equal(await run('window.fixture.undos[0].artifact'), 'meeting');
    await click('Find');
    await until(`${rows} === 3`);
    await run(`document.querySelectorAll('.correction-row button')[1].click()`);
    await settle();
    await click('Replace this');
    await until(`${rows} === 2`);
    assert.deepEqual(await run('window.fixture.commits[1].keys'), ['transcript/1']);
    await click('Undo');
    await until(`${rows} === 3`);
    await run('document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true}))');
    await until(`!${dialog}`);
    assert.deepEqual(errors, []);
    console.log(
      'TERMINOLOGY PASS find/preview/scope/selection/replace one and all/undo/stale edits/remember opt-in',
    );
    win.destroy();
    app.quit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
