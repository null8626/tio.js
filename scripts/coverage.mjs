'use strict'

import { dirname, join } from 'node:path'
import { exec, execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { promisify } from 'node:util'
import { writeFile } from 'node:fs/promises'

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..'),
  EXEC_OPTIONS = {
    cwd: ROOT_DIR
  },
  XML_CLOSING_TAG = String.fromCodePoint(
    0x3c,
    0x2f,
    0x74,
    0x65,
    0x73,
    0x74,
    0x73,
    0x75,
    0x69,
    0x74,
    0x65,
    0x73,
    0x3e
  ),
  execute = promisify(exec)

try {
  execSync('pnpx tsrs -p .', EXEC_OPTIONS)

  const output = execSync(
      'pnpx c8 node --import tsx --test tio.test.ts --test-reporter=junit',
      EXEC_OPTIONS
    )
      .toString()
      .trim(),
    segments = output.split(XML_CLOSING_TAG),
    xml = (segments.slice(0, -1).join(XML_CLOSING_TAG).trim() + XML_CLOSING_TAG).replaceAll(
      '&amp;quot;',
      '&quot;'
    ),
    coverage = segments[segments.length - 1].trim()

  await Promise.all([
    writeFile(join(ROOT_DIR, 'junit.xml'), xml),
    execute('pnpx c8 report --reporter=lcov', EXEC_OPTIONS)
  ])

  console.log(coverage)
} catch (err) {
  if (!err.message?.startsWith('Command failed: ')) {
    throw err
  }

  process.exit(err.status)
}
