export interface WebsiteScrapeResult {
  ok: boolean
  url: string
  engine: 'scrapfly' | 'scrapfly_local_fallback' | 'http_fallback' | 'fallback_preview'
  scrapflyInstalled: boolean
  siteName: string
  title: string
  description: string
  headings: string[]
  text: string
  emails: string[]
  phones: string[]
  bookingLinks: string[]
  structuredData: Array<Record<string, unknown>>
  error?: string
}

export interface ScraperEnv {
  SCRAPFLY_API_KEY?: string
  PYTHON_BIN?: string
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
}

function extractTextFromHtml(
  rawHtml: string
): Pick<WebsiteScrapeResult, 'siteName' | 'title' | 'description' | 'headings' | 'text' | 'emails' | 'phones' | 'bookingLinks' | 'structuredData'> {
  const title = decodeHtmlEntities(rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim() ?? '')
  const description = decodeHtmlEntities(
    rawHtml.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1]?.trim() ??
    rawHtml.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)?.[1]?.trim() ??
    rawHtml.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1]?.trim() ??
    ''
  )
  const siteName = decodeHtmlEntities(
    rawHtml.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i)?.[1]?.trim() ?? ''
  )

  const headings = Array.from(rawHtml.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi))
    .map(m => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(Boolean)
    .slice(0, 15)

  const links = Array.from(rawHtml.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)).map(m => m[1])
  const bookingLinks = links
    .filter(l => /calendly\.com|cal\.com|acuityscheduling\.com|oncehub\.com|hubspot\.com\/meetings/i.test(l))
    .slice(0, 3)

  const structuredData: Array<Record<string, unknown>> = []
  for (const m of rawHtml.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(m[1].trim())
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object') structuredData.push(item as Record<string, unknown>)
        }
      } else if (parsed && typeof parsed === 'object') {
        structuredData.push(parsed as Record<string, unknown>)
      }
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }

  const text = decodeHtmlEntities(
    rawHtml
      .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  ).slice(0, 12000)

  const emails = Array.from(new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [])).slice(0, 5)
  const phones = Array.from(new Set(text.match(/\+?\d[\d\s().-]{7,}\d/g) ?? [])).slice(0, 5)

  return {
    siteName: siteName.slice(0, 160),
    title: title.slice(0, 240),
    description: description.slice(0, 600),
    headings,
    text,
    emails,
    phones,
    bookingLinks,
    structuredData: structuredData.slice(0, 6),
  }
}

async function runPythonScrapfly(url: string, env: ScraperEnv): Promise<WebsiteScrapeResult | null> {
  try {
    const getBuiltinModule = (globalThis as { process?: { getBuiltinModule?: (id: string) => any } }).process?.getBuiltinModule
    if (typeof getBuiltinModule !== 'function') return null
    const cp = getBuiltinModule('node:child_process') as {
      spawnSync: (cmd: string, args: string[], opts: Record<string, unknown>) => { status: number | null; stdout: string; stderr: string }
    } | undefined
    const path = getBuiltinModule('node:path') as { dirname: (p: string) => string; resolve: (...parts: string[]) => string } | undefined
    const urlMod = getBuiltinModule('node:url') as { fileURLToPath: (u: string) => string } | undefined
    const fs = getBuiltinModule('node:fs') as { existsSync: (p: string) => boolean } | undefined
    if (!cp || !path || !urlMod || !fs) return null

    const here = path.dirname(urlMod.fileURLToPath(import.meta.url))
    const scriptPath = path.resolve(here, '..', 'scripts', 'scrape_website.py')
    if (!fs.existsSync(scriptPath)) return null

    const pythonBins = [env.PYTHON_BIN, 'python', 'python3'].filter(Boolean) as string[]
    for (const bin of pythonBins) {
      const proc = cp.spawnSync(bin, [scriptPath], {
        input: JSON.stringify({ url }),
        encoding: 'utf8',
        timeout: 18000,
        env: {
          ...process.env,
          ...(env.SCRAPFLY_API_KEY ? { SCRAPFLY_API_KEY: env.SCRAPFLY_API_KEY } : {}),
        },
      })
      if (proc.status === 0 && proc.stdout?.trim()) {
        const parsed = JSON.parse(proc.stdout.trim()) as {
          ok?: boolean
          url?: string
          engine?: WebsiteScrapeResult['engine']
          scrapfly_installed?: boolean
          site_name?: string
          title?: string
          description?: string
          headings?: string[]
          text?: string
          emails?: string[]
          phones?: string[]
          booking_links?: string[]
          structured_data?: Array<Record<string, unknown>>
          error?: string
        }
        return {
          ok: Boolean(parsed.ok),
          url: parsed.url || url,
          engine: parsed.engine ?? 'scrapfly_local_fallback',
          scrapflyInstalled: Boolean(parsed.scrapfly_installed),
          siteName: parsed.site_name ?? '',
          title: parsed.title ?? '',
          description: parsed.description ?? '',
          headings: Array.isArray(parsed.headings) ? parsed.headings : [],
          text: parsed.text ?? '',
          emails: Array.isArray(parsed.emails) ? parsed.emails : [],
          phones: Array.isArray(parsed.phones) ? parsed.phones : [],
          bookingLinks: Array.isArray(parsed.booking_links) ? parsed.booking_links : [],
          structuredData: Array.isArray(parsed.structured_data) ? parsed.structured_data : [],
          error: parsed.error,
        }
      }
    }
  } catch {
    // Fall through to HTTP fetch / Scrapfly REST API
  }
  return null
}

async function runEdgeScrapflyOrFetch(url: string, env: ScraperEnv): Promise<WebsiteScrapeResult> {
  if (env.SCRAPFLY_API_KEY) {
    try {
      const endpoint = `https://api.scrapfly.io/scrape?key=${encodeURIComponent(env.SCRAPFLY_API_KEY)}&url=${encodeURIComponent(url)}&asp=true&render_js=true`
      const res = await fetch(endpoint, { signal: AbortSignal.timeout(15000) })
      if (res.ok) {
        const payload = await res.json() as { result?: { content?: string } }
        const html = payload.result?.content ?? ''
        const parsed = extractTextFromHtml(html)
        return {
          ok: true,
          url,
          engine: 'scrapfly',
          scrapflyInstalled: true,
          ...parsed,
        }
      }
    } catch {
      // Fall through to direct fetch
    }
  }

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'BuildicyBot/1.0' } })
    if (res.ok) {
      const html = (await res.text()).slice(0, 200000)
      const parsed = extractTextFromHtml(html)
      return {
        ok: true,
        url,
        engine: 'http_fallback',
        scrapflyInstalled: false,
        ...parsed,
      }
    }
  } catch (err) {
    return {
      ok: false,
      url,
      engine: 'fallback_preview',
      scrapflyInstalled: false,
      siteName: '',
      title: '',
      description: '',
      headings: [],
      text: '',
      emails: [],
      phones: [],
      bookingLinks: [],
      structuredData: [],
      error: err instanceof Error ? err.message : 'Unable to reach website',
    }
  }

  return {
    ok: false,
    url,
    engine: 'fallback_preview',
    scrapflyInstalled: false,
    siteName: '',
    title: '',
    description: '',
    headings: [],
    text: '',
    emails: [],
    phones: [],
    bookingLinks: [],
    structuredData: [],
  }
}

export async function scrapeWebsiteContent(url: string, env: ScraperEnv = {}): Promise<WebsiteScrapeResult> {
  const pyResult = await runPythonScrapfly(url, env)
  if (pyResult && pyResult.ok) return pyResult

  const edgeResult = await runEdgeScrapflyOrFetch(url, env)
  if (edgeResult.ok) return edgeResult

  const hostname = (() => {
    try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
  })()

  return {
    ok: false,
    url,
    engine: 'fallback_preview',
    scrapflyInstalled: pyResult?.scrapflyInstalled ?? false,
    siteName: hostname,
    title: hostname,
    description: `Website ${url} queued for extraction.`,
    headings: [],
    text: `Website ${url} (${hostname}).`,
    emails: [],
    phones: [],
    bookingLinks: [],
    structuredData: [],
    error: pyResult?.error ?? edgeResult.error,
  }
}
