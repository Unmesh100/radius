/* global require, process, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron main-process fixture is CommonJS. */
const assert = require('node:assert/strict')
const { readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const runDir = process.env.RADIUS_SPLIT_GLASS_RUN_DIR
app.setPath('userData', join(runDir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  app.dock?.hide()
  const window = new BrowserWindow({ show: false, width: 900, height: 600,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  try {
    await window.loadURL('about:blank')
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/shared/styles/browser-shell.css'), 'utf8')
    await window.webContents.insertCSS(css)
    const cases = await window.webContents.executeJavaScript(`(() => {
      document.body.innerHTML = '<div class="window-frame"><div class="two-pane-container">'
        + '<div class="two-pane-background"></div><div class="two-pane-left two-pane-left-inset">'
        + '<div class="browser-frame" data-split-active="true"><div class="browser-split-node">'
        + '<div class="browser-split-cell" data-split="true" data-focused="true"></div>'
        + '</div></div></div></div></div>';
      document.documentElement.style.cssText = '--pane-bg-solid:rgb(252,252,251);'
        + '--browser-pane-radius-normal:10px;--theme-border-subtle:gray;--theme-accent:blue';
      const select = name => document.querySelector('.' + name);
      const style = name => getComputedStyle(select(name));
      const result = [];
      for (const dark of [false,true]) for (const native of [false,true])
        for (const chat of [false,true]) for (const axis of ['horizontal','vertical']) {
          document.documentElement.classList.toggle('dark', dark);
          select('window-frame').dataset.nativeSidebarMode = native ? 'native' : 'html';
          select('two-pane-container').dataset.chatOpen = String(chat);
          select('browser-split-node').dataset.axis = axis;
          const cell = style('browser-split-cell');
          result.push({ dark, native, chat, axis,
            backgrounds: ['browser-frame','two-pane-background','browser-split-node'].map(name => style(name).backgroundColor),
            shadows: ['browser-frame','two-pane-container','two-pane-left-inset','browser-split-cell'].map(name => style(name).boxShadow),
            pane: cell.backgroundColor, outline: cell.outlineStyle,
            outlineWidth: cell.outlineWidth, outlineOffset: cell.outlineOffset,
            radius: cell.borderRadius });
        }
      return result;
    })()`)
    for (const entry of cases) {
      const label = JSON.stringify(entry)
      assert.ok(entry.backgrounds.every((value) => value === 'rgba(0, 0, 0, 0)'), label)
      assert.ok(entry.shadows.every((value) => value === 'none'), label)
      assert.equal(entry.pane, 'rgb(252, 252, 251)', label)
      assert.equal(entry.radius, '10px', label)
      assert.equal(entry.outline, entry.native ? 'none' : 'solid', label)
      if (!entry.native) {
        assert.equal(entry.outlineWidth, '3px', label)
        assert.equal(entry.outlineOffset, '0px', label)
      }
    }
    const spacingCases = await window.webContents.executeJavaScript(`(() => {
      const results = [];
      const leaf = id => ({ id });
      const make = node => {
        const element = document.createElement('div');
        if (!node.children) {
          element.className = 'browser-split-cell';
          element.dataset.cellId = node.id;
          element.dataset.split = 'true';
          return element;
        }
        element.className = 'browser-split-node';
        element.dataset.axis = node.axis;
        node.children.forEach((child, index) => {
          if (index) {
            const handle = document.createElement('div');
            handle.className = 'browser-split-resize-handle';
            handle.dataset.axis = node.axis;
            element.append(handle);
          }
          const wrapper = document.createElement('div');
          wrapper.className = 'browser-split-child';
          wrapper.style.cssText = 'flex-grow:' + node.weights[index] + ';flex-shrink:1;flex-basis:0';
          wrapper.append(make(child));
          element.append(wrapper);
        });
        return element;
      };
      const rect = element => {
        const r = element.getBoundingClientRect();
        return { left:r.left, top:r.top, right:r.right, bottom:r.bottom, width:r.width, height:r.height };
      };
      for (const axis of ['horizontal','vertical']) for (const nestedFirst of [false,true])
        for (const weights of [[1,1],[1,3]]) for (const size of [[620,420],[946,788]]) {
          document.documentElement.removeAttribute('data-contentview-html-fullscreen');
          const nested = {axis:axis === 'horizontal' ? 'vertical' : 'horizontal', children:[leaf('b'),leaf('c')], weights};
          const root = make({axis, children:nestedFirst ? [nested,leaf('a')] : [leaf('a'),nested], weights:[1,1]});
          const frame = document.createElement('div');
          frame.className = 'browser-frame';
          frame.dataset.splitActive = 'true';
          frame.style.cssText = 'display:flex;flex-direction:column;position:fixed;left:0;top:0;width:' + size[0] + 'px;height:' + size[1] + 'px';
          frame.append(root);
          document.body.replaceChildren(frame);
          const cell = id => root.querySelector('[data-cell-id="' + id + '"]');
          const entry = {axis,nestedFirst,weights,size,a:rect(cell('a')),b:rect(cell('b')),c:rect(cell('c'))};
          cell('c').dataset.htmlFullscreen = 'true';
          document.documentElement.dataset.contentviewHtmlFullscreen = 'true';
          entry.fullscreen = rect(cell('c'));
          results.push(entry);
        }
      return results;
    })()`)
    // Gutter between sibling panes: each leaf's 3px margin plus the 6px resize
    // handle (browser-shell.css, .browser-split-child > .browser-split-cell
    // and .browser-split-resize-handle).
    const gutter = 3 + 6 + 3
    const near = (actual, expected, entry) => assert.ok(Math.abs(actual - expected) < 0.02,
      `${actual} != ${expected}: ${JSON.stringify(entry)}`)
    for (const entry of spacingCases) {
      const { a, b, c, axis, nestedFirst, size, fullscreen } = entry
      near(Math.min(a.top, b.top, c.top), 0, entry)
      near(Math.max(a.bottom, b.bottom, c.bottom), size[1], entry)
      if (axis === 'horizontal') {
        near(b.top, a.top, entry); near(c.bottom, a.bottom, entry)
        near(b.left, c.left, entry); near(b.right, c.right, entry)
        near(c.top - b.bottom, gutter, entry)
        near(nestedFirst ? a.left - b.right : b.left - a.right, gutter, entry)
        near(a.width, b.width, entry)
      } else {
        near(b.left, a.left, entry); near(c.right, a.right, entry)
        near(b.top, c.top, entry); near(b.bottom, c.bottom, entry)
        near(c.left - b.right, gutter, entry)
        near(nestedFirst ? a.top - b.bottom : b.top - a.bottom, gutter, entry)
        near(a.height, b.height, entry)
      }
      near(fullscreen.left, 0, entry); near(fullscreen.top, 0, entry)
      near(fullscreen.width, size[0], entry); near(fullscreen.height, size[1], entry)
    }
    assert.equal(window.isVisible(), false)
    writeFileSync(join(runDir, 'result.json'), JSON.stringify({ cases,
      spacingCases, hiddenWindowOnly: true, versions: process.versions }, null, 2))
    window.destroy()
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error.stack || error))
    window.destroy()
    app.exit(1)
  }
})
