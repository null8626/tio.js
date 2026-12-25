// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2021-2027 null8626

/**
 * @name tio.js
 * @description Evaluate code in a sandboxed environment everywhere with TryItOnline.
 * @copyright Copyright (c) 2021-2027 null8626
 * @license MIT
 * @author null8626
 * @version 4.1.1
 */

import { Timeout, request, validStringArray } from './util.js'
import type { Tio, TioLanguage, TioOptions, TioResponse } from '../typings.d.ts'
import { deflateRaw, gunzip } from 'node:zlib'
import { inspect, promisify } from 'node:util'
import { TioError } from './error.js'
import languages from './languages.js'
import { randomBytes } from 'node:crypto'

const DEBUG_REGEX =
    /(?<debug>[\s\S]*)Real time: (?<realTime>[\d.]+) s\nUser time: (?<userTime>[\d.]+) s\nSys\. time: (?<sysTime>[\d.]+) s\nCPU share: (?<CPUshare>[\d.]+) %\nExit code: (?<exitCode>\d+)$/u,
  RUNURL_REGEX = /^var runURL = "\/cgi-bin\/static\/(?<runHash>[^"]+)";$/mu,
  SCRIPT_REGEX = /<script src="(?<scriptURL>\/static\/[0-9a-f]+-frontend\.js)" defer><\/script>/u,
  deflateRawAsync = promisify(deflateRaw),
  gunzipAsync = promisify(gunzip)

let defaultLanguage: TioLanguage = 'javascript-node',
  nextRefresh = 0,
  runHash: string | null = null,
  defaultTimeout = Number.POSITIVE_INFINITY,
  defaultCflags: string[] = [],
  defaultArgv: string[] = [],
  refreshTimeout = 0

async function prepare(): Promise<void> {
  if (runHash !== null && Date.now() < nextRefresh) {
    return
  }

  const scrapeResponse = await (await request('/')).text(),
    frontendJSURL = SCRIPT_REGEX.exec(scrapeResponse)?.groups?.scriptURL

  /* node:coverage ignore next 5 */
  if (frontendJSURL === undefined) {
    throw new TioError(
      'An error occurred while scraping tio.run. Please try again later or report this bug to the developer.'
    )
  }

  const frontendJSResponse = await request(frontendJSURL)
  refreshTimeout =
    parseInt(
      /max-age=(?<maxAge>\d+)/u.exec(frontendJSResponse.headers.get('Cache-Control')!)!.groups!
        .maxAge,
      10
    ) * 1000

  /* node:coverage ignore next 5 */
  if (!refreshTimeout || isNaN(refreshTimeout)) {
    throw new TioError(
      'An error occurred while scraping tio.run. Please try again later or report this bug to the developer.'
    )
  }

  const frontendJS = await frontendJSResponse.text(),
    newRunHash = RUNURL_REGEX.exec(frontendJS)?.groups?.runHash

  /* node:coverage ignore next 5 */
  if (newRunHash === undefined) {
    throw new TioError(
      'An error occurred while scraping tio.run. Please try again later or report this bug to the developer.'
    )
  }

  runHash = newRunHash
  nextRefresh = Date.now() + refreshTimeout
}

async function evaluate(
  code: string,
  options: TioOptions,
  ab: AbortController,
  tm: Timeout
): Promise<string | null> {
  const cflags = options.cflags!.map(f => `${f}\0`).join(''),
    argv = options.argv!.map(a => `${a}\0`).join('')

  try {
    const response = await request(
        `/cgi-bin/static/${runHash}/${randomBytes(16).toString('hex')}`,
        {
          body: new Uint8Array(
            await deflateRawAsync(
              `Vargs\0${
                options.argv!.length
              }\0${argv}Vlang\0\x31\0${options.language!}\0VTIO_CFLAGS\0${
                options.cflags!.length
              }\0${cflags}VTIO_OPTIONS\0\x30\0F.code.tio\0${
                code.length
              }\0${code}F.input.tio\0\x30\0R`,
              { level: 9 }
            )
          ),
          method: 'POST',
          signal: ab.signal
        }
      ),
      reader = response.body?.getReader(),
      chunks: Uint8Array[] = []
    let total = 0

    if (reader) {
      let data: ReadableStreamReadResult<Uint8Array> | null

      // oxlint-disable-next-line eslint/no-await-in-loop
      while ((data = await Promise.race([reader.read(), tm.promise])) !== null) {
        if (data.done) {
          const rawResult = new Uint8Array(total)
          let offset = 0

          for (const chunk of chunks) {
            rawResult.set(chunk, offset)

            offset += chunk.length
          }

          // oxlint-disable-next-line eslint/no-await-in-loop
          return (await gunzipAsync(rawResult)).toString()
        }

        chunks.push(data.value)
        total += data.value.length
      }

      // oxlint-disable-next-line eslint/no-void
      void reader.cancel()
    } /* node:coverage ignore next 6 */ // oxlint-disable-next-line typescript/no-explicit-any
  } catch (err: any) {
    // oxlint-disable-next-line typescript/no-unsafe-member-access
    if (err.name !== 'AbortError') {
      throw err
    }
  }

  return null
}

/**
 * The optional options to be passed onto tio().
 * @typedef {object} TioOptions
 * @property {string} [language] - The preferred language ID.
 * @property {number} [timeout] - How much milliseconds for the client to wait before the request times out. Great for surpressing infinite loops. Defaults to Number.POSITIVE_INFINITY.
 * @property {string[]} [cflags] - Extra arguments to be passed onto the compiler (Only works in compiled languages).
 * @property {string[]} [argv] - Custom command-line arguments.
 * @public
 */

/**
 * The evaluated response.
 * @typedef {object} TioResponse
 * @property {string} output - The output from the command line.
 * @property {boolean} timedOut - Whether the request timed out or not.
 * @property {number} realTime - The time it takes to evaluate the code in real-time.
 * @property {number} userTime - The time it takes to evaluate the code in user-time.
 * @property {number} sysTime - The time it takes to evaluate the code in system-time.
 * @property {number} CPUshare - The CPU share percentage value.
 * @property {number} exitCode - The program's exit code.
 * @public
 */

/**
 * Evaluates a code.
 * @param {string} code - The source code to be evaluated.
 * @param {TioOptions} [options] - The optional options to be passed in to override the default options.
 * @returns {Promise<TioResponse>} The evaluated response.
 * @async
 * @throws {TioError} The user supplied invalid arguments or the client couldn't scrape tio.run.
 * @throws {import('./error.js').TioHttpError} The client received an invalid HTTP response from the tio.run servers. This is usually not expected.
 * @public
 * @see {@link https://github.com/null8626/tio.js#examples}
 * @example await tio('console.log("Hello, World!");')
 * @example await tio('print("Hello, World!")', { language: 'python3' })
 * @example await tio('console.log("Hello, World!");', { timeout: 2000 })
 * @example await tio('console.log(process.argv.slice(2).join(", "));', { argv: ['Hello', 'World!'] })
 */
const tio: Tio = (async (code: string, options?: TioOptions): Promise<TioResponse> => {
  let specifiedOptions = options ?? {}

  if (
    'timeout' in specifiedOptions &&
    specifiedOptions.timeout !== Number.POSITIVE_INFINITY &&
    (!Number.isSafeInteger(specifiedOptions.timeout) || specifiedOptions.timeout! < 500)
  ) {
    throw new TioError(
      `Timeout must be a valid integer and it's value must be 500 or greater. Got ${inspect(
        specifiedOptions.timeout
      )}`
    )
  } else if (
    'language' in specifiedOptions &&
    specifiedOptions.language !== defaultLanguage &&
    !languages.includes(specifiedOptions.language!)
  ) {
    throw new TioError(
      `Unsupported/invalid language ID provided (Got ${inspect(
        specifiedOptions.language
      )}), a list of supported language IDs can be seen in \`tio.languages\`.`
    )
  } else if ('cflags' in specifiedOptions && !validStringArray(specifiedOptions.cflags)) {
    throw new TioError(
      `Compiler flags must be a valid array of strings. Got ${inspect(specifiedOptions.cflags)}`
    )
  } else if ('argv' in specifiedOptions && !validStringArray(specifiedOptions.argv)) {
    throw new TioError(
      `Command-line arguments must be a valid array of strings. Got ${inspect(specifiedOptions.argv)}`
    )
  }

  specifiedOptions = {
    argv: defaultArgv,
    cflags: defaultCflags,
    language: defaultLanguage,
    timeout: defaultTimeout,
    ...specifiedOptions
  }

  await prepare()

  const ab = new AbortController(),
    result = await evaluate(code, specifiedOptions, ab, new Timeout(ab, specifiedOptions.timeout))

  ab.abort()

  if (result === null) {
    const timeoutInSecs = specifiedOptions.timeout! / 1000

    return Object.freeze({
      CPUshare: 0,
      exitCode: 124,
      output: `Request timed out after ${specifiedOptions.timeout}ms`,
      realTime: timeoutInSecs,
      sysTime: timeoutInSecs,
      timedOut: true,
      userTime: timeoutInSecs
    })
  }

  const s = result.substring(16).split(result.substring(0, 16)),
    m = DEBUG_REGEX.exec(s[1])

  return Object.freeze({
    CPUshare: parseFloat(m!.groups!.CPUshare),
    exitCode: parseInt(m!.groups!.exitCode, 10),
    output: s[0] || m!.groups!.debug,
    realTime: parseFloat(m!.groups!.realTime),
    sysTime: parseFloat(m!.groups!.sysTime),
    timedOut: false,
    userTime: parseFloat(m!.groups!.userTime)
  })
}) as Tio

Object.defineProperties(tio, {
  defaultArgv: {
    configurable: false,
    enumerable: true,

    get(): string[] {
      return defaultArgv
    },

    set(argv: string[]) {
      if (!validStringArray(argv)) {
        throw new TioError(
          `Command-line arguments must be a valid array of strings. Got ${inspect(argv)}`
        )
      }

      defaultArgv = argv
    }
  },

  defaultCflags: {
    configurable: false,
    enumerable: true,

    get(): string[] {
      return defaultCflags
    },

    set(cflags: string[]) {
      if (!validStringArray(cflags)) {
        throw new TioError(
          `Compiler flags must be a valid array of strings. Got ${inspect(cflags)}`
        )
      }

      defaultCflags = cflags
    }
  },

  defaultLanguage: {
    configurable: false,
    enumerable: true,

    get(): TioLanguage {
      return defaultLanguage
    },

    set(lang: TioLanguage) {
      if (lang !== defaultLanguage && !languages.includes(lang)) {
        throw new TioError(
          `Unsupported/invalid language ID provided (${lang}), a list of supported language IDs can be seen in \`tio.languages\`.`
        )
      }

      defaultLanguage = lang
    }
  },

  defaultTimeout: {
    configurable: false,
    enumerable: true,

    get(): number {
      return defaultTimeout
    },

    set(timeout: number) {
      if (
        timeout !== Number.POSITIVE_INFINITY &&
        (!Number.isSafeInteger(timeout) || timeout < 500)
      ) {
        throw new TioError(
          `Timeout must be a valid integer and it's value must be 500 or greater. Got ${inspect(
            timeout
          )}`
        )
      }

      defaultTimeout = timeout
    }
  },

  languages: {
    configurable: false,
    enumerable: true,
    value: languages,
    writable: false
  }
})

export default tio
