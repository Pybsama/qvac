import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import stow from 'bare-stow'

const sdk = fileURLToPath(new URL('../', import.meta.url))

test('Node worker stdout respects the console setting and keeps stderr diagnostics', async (t) => {
  const dir = fs.mkdtempSync(path.join(sdk, 'test', 'tmp-worker-stdout-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const worker = path.join(dir, 'worker.mjs')
  const configPath = path.join(dir, 'qvac.config.json')
  // Write directly to fd 1, including the line break between tensor files.
  const progress = '\r#\x1b[K\n\n'
  fs.writeFileSync(
    worker,
    `import fs from 'bare-fs'
     fs.writeSync(1, new Uint8Array(${JSON.stringify([...Buffer.from(progress)])}))
     console.error('worker diagnostic')
     Bare.exit(3)`
  )
  const probe = `
    import { getRPC } from '#rpc'
    try {
      await getRPC()
      throw Error('worker unexpectedly started')
    } catch (error) {
      if (error.name !== 'WORKER_STARTUP_FAILED' || !error.stderrTail?.includes('worker diagnostic')) {
        throw error
      }
    }
  `
  const bundle = path.join(dir, 'bundle')
  for await (const artifact of stow(
    pathToFileURL(worker).href,
    'bare-sidecar',
    pathToFileURL(bundle).href,
    {
      hosts: [`${process.platform}-${process.arch}`]
    }
  )) {
    assert.ok(artifact.url)
  }
  for (const [config, visible] of [
    [{}, false],
    [{ loggerConsoleOutput: false, loggerLevel: 'off' }, false],
    [{ loggerConsoleOutput: true, loggerLevel: 'off' }, false],
    [{ loggerConsoleOutput: true }, true]
  ] as const) {
    fs.writeFileSync(configPath, JSON.stringify(config))
    for (const source of [worker, bundle]) {
      const child = spawnSync(process.execPath, ['--input-type=module', '--eval', probe], {
        cwd: sdk,
        env: { ...process.env, QVAC_WORKER_PATH: source, QVAC_CONFIG_PATH: configPath },
        timeout: 15_000,
        encoding: 'utf8'
      })
      assert.equal(child.status, 0, child.stderr)
      if (visible) assert.ok(child.stdout.includes(progress))
      else assert.equal(child.stdout, '', JSON.stringify({ source, config }))
    }
  }
})
