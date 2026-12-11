import html
import json
import os
import re
import sys
from urllib.request import Request, urlopen

try:
    from scrapfly import ScrapeConfig, ScrapflyClient  # type: ignore
    HAS_SCRAPFLY = True
except Exception:
    HAS_SCRAPFLY = False


def extract_json_ld(raw_html: str) -> list:
    items = []
    for block in re.findall(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',
        raw_html,
        re.IGNORECASE,
    ):
        try:
            parsed = json.loads(block.strip())
            if isinstance(parsed, list):
                items.extend(parsed[:4])
            elif isinstance(parsed, dict):
                items.append(parsed)
        except Exception:
            continue
    return items[:6]


def strip_html(raw_html: str) -> dict:
    title_match = re.search(r"<title[^>]*>(.*?)</title>", raw_html, re.IGNORECASE | re.DOTALL)
    title = html.unescape(re.sub(r"\s+", " ", title_match.group(1)).strip()) if title_match else ""

    desc_match = re.search(
        r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)["\']',
        raw_html,
        re.IGNORECASE,
    ) or re.search(
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']description["\']',
        raw_html,
        re.IGNORECASE,
    ) or re.search(
        r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']+)["\']',
        raw_html,
        re.IGNORECASE,
    )
    description = html.unescape(desc_match.group(1).strip()) if desc_match else ""

    og_site_match = re.search(
        r'<meta[^>]+property=["\']og:site_name["\'][^>]+content=["\']([^"\']+)["\']',
        raw_html,
        re.IGNORECASE,
    )
    site_name = html.unescape(og_site_match.group(1).strip()) if og_site_match else ""

    headings = [
        html.unescape(re.sub(r"<[^>]+>", " ", h)).strip()
        for h in re.findall(r"<h[1-3][^>]*>(.*?)</h[1-3]>", raw_html, re.IGNORECASE | re.DOTALL)
    ]
    headings = [re.sub(r"\s+", " ", h) for h in headings if h.strip()][:15]

    links = re.findall(r'href=["\'](https?://[^"\']+)["\']', raw_html, re.IGNORECASE)
    booking_links = [
        link for link in links
        if any(dom in link.lower() for dom in ("calendly.com", "cal.com", "acuityscheduling.com", "oncehub.com", "hubspot.com/meetings"))
    ]

    structured_data = extract_json_ld(raw_html)

    cleaned = re.sub(r"<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", raw_html, flags=re.IGNORECASE | re.DOTALL)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = html.unescape(re.sub(r"\s+", " ", cleaned)).strip()

    emails = sorted(set(re.findall(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", cleaned)))[:5]
    phones = sorted(set(re.findall(r"\+?\d[\d\s().-]{7,}\d", cleaned)))[:5]

    return {
        "site_name": site_name[:160],
        "title": title[:240],
        "description": description[:600],
        "headings": headings,
        "text": cleaned[:12000],
        "emails": emails,
        "phones": phones,
        "booking_links": booking_links[:3],
        "structured_data": structured_data,
    }


def scrape_url(url: str) -> dict:
    api_key = os.environ.get("SCRAPFLY_API_KEY", "").strip()

    if HAS_SCRAPFLY and api_key:
        try:
            client = ScrapflyClient(key=api_key)
            result = client.scrape(ScrapeConfig(url=url, asp=True, render_js=True))
            content = result.content or ""
            parsed = strip_html(content)
            return {
                "ok": True,
                "url": url,
                "engine": "scrapfly",
                "scrapfly_installed": True,
                **parsed,
            }
        except Exception as exc:
            return {
                "ok": False,
                "url": url,
                "engine": "scrapfly",
                "scrapfly_installed": True,
                "error": str(exc),
            }

    req = Request(url, headers={"User-Agent": "BuildicyBot/1.0 (+https://buildicy.com)"})
    with urlopen(req, timeout=10) as resp:
        raw_bytes = resp.read(200_000)
        raw_html = raw_bytes.decode("utf-8", errors="replace")

    parsed = strip_html(raw_html)
    return {
        "ok": True,
        "url": url,
        "engine": "scrapfly_local_fallback" if HAS_SCRAPFLY else "http_fallback",
        "scrapfly_installed": HAS_SCRAPFLY,
        **parsed,
    }


def main() -> None:
    payload_raw = sys.stdin.read().strip()
    url = ""
    if payload_raw:
        try:
            data = json.loads(payload_raw)
            url = str(data.get("url", "")).strip()
        except Exception:
            url = ""
    if not url and len(sys.argv) >= 2:
        url = sys.argv[1].strip()

    if not url:
        print(json.dumps({"ok": False, "error": "Missing URL"}))
        return

    try:
        print(json.dumps(scrape_url(url)))
    except Exception as exc:
        print(json.dumps({
            "ok": False,
            "url": url,
            "engine": "http_fallback",
            "scrapfly_installed": HAS_SCRAPFLY,
            "error": str(exc),
        }))


if __name__ == "__main__":
    main()
