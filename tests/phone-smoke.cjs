// Exercise the generated HTTPS companion in a phone-sized, isolated Chromium session.
const { app, BrowserWindow, session } = require('electron')
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { execFileSync } = require('node:child_process')
const { X509Certificate } = require('node:crypto')
const { createServer } = require('node:net')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const folder = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'phone-viewport-'))
app.setPath('userData', folder)
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(folder, { recursive: true, force: true }))
const timeout = setTimeout(() => app.exit(1), 30000)
app
  .whenReady()
  .then(async () => {
    const listener = createServer()
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const port = listener.address().port
    await new Promise((resolve) => listener.close(resolve))
    const cert = join(folder, 'test.pem'),
      key = join(folder, 'test-key.pem'),
      cfg = join(folder, 'ssl.cnf')
    writeFileSync(
      cfg,
      '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=Test\n[ext]\nsubjectAltName=IP:127.0.0.1\n',
    )
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-config',
        cfg,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    )
    const origin = 'https://127.0.0.1:' + port
    process.env.B3_MOBILE_CONFIG = join(folder, 'mobile.json')
    writeFileSync(
      process.env.B3_MOBILE_CONFIG,
      JSON.stringify({ address: '127.0.0.1', origin, cert, key }),
    )
    const { startMobileFromEnv } = require('../dist/phone-test.cjs')
    const mobile = await startMobileFromEnv(() => ({
      accountId: 'test',
      items: [{ id: 'secret-id', subject: 'Question', body: '<script>test</script> private answer' }],
    }))
    const pin = new X509Certificate(readFileSync(cert)).fingerprint256
    const isolated = session.fromPartition('phone-test')
    isolated.setCertificateVerifyProc((req, cb) =>
      cb(
        req.hostname === '127.0.0.1' && new X509Certificate(req.certificate.data).fingerprint256 === pin
          ? 0
          : -2,
      ),
    )
    const win = new BrowserWindow({
      width: 390,
      height: 844,
      show: false,
      webPreferences: {
        session: isolated,
        backgroundThrottling: false,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    })
    const run = (s) => win.webContents.executeJavaScript(s)
    const wait = async (match) => {
      for (let i = 0; i < 100; i++) {
        if (await run(match)) return
        await new Promise((r) => setTimeout(r, 80))
      }
      throw Error('Missing phone state: ' + match)
    }
    try {
      await win.loadURL(mobile.pair())
      await wait('document.querySelector("#code").textContent.length===6')
      assert.equal(await run('location.hash'), '')
      assert.equal(await run('document.cookie'), '')
      assert.equal(await run('document.body.innerText.includes("private answer")'), false)
      const code = await run('document.querySelector("#code").textContent')
      assert.equal(code, mobile.status().pending)
      mobile.approve(code)
      await wait('document.querySelector("summary")!==null')
      await run('document.querySelector("summary").click()')
      assert.equal(
        await run('document.querySelector("article").textContent'),
        '<script>test</script> private answer',
      )
      assert.equal(
        await run(
          'document.documentElement.scrollWidth <= innerWidth && !document.body.innerHTML.includes("secret-id")',
        ),
        true,
      )
      mobile.revoke()
      await run('document.getElementById("refresh").click()')
      await wait('document.querySelector("h1").textContent==="Connection ended"')
      assert.equal(await run('document.querySelector("#items").childElementCount'), 0)
      console.log('Passed: 390px phone pairing, approval, display, escaping and revocation')
    } finally {
      await mobile.close()
    }
    clearTimeout(timeout)
    app.exit(0)
  })
  .catch((e) => {
    console.error(e.message)
    app.exit(1)
  })
