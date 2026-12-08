import { Router, type IRouter } from "express";

const router: IRouter = Router();

const RATE_SERIES_URL = "https://www.bankofcanada.ca/valet/observations/V39079/json?recent=40";
const PRESS_FEED_URL = "https://www.bankofcanada.ca/content_type/press-releases/feed/";
const UPCOMING_FEED_URL = "https://www.bankofcanada.ca/content_type/upcoming-events/feed/";

type FeedItem = {
  title: string;
  link: string;
  publishedAt: string | null;
  description: string;
};

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? decodeXml(match[1]) : "";
}

function parseFeed(xml: string): FeedItem[] {
  return [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map((match) => {
    const item = match[1];
    const published = extractTag(item, "pubDate") || extractTag(item, "dc:date");
    return {
      title: extractTag(item, "title"),
      link: extractTag(item, "link"),
      publishedAt: published ? new Date(published).toISOString() : null,
      description: extractTag(item, "description"),
    };
  });
}

function classifyDecision(title: string): "hike" | "cut" | "hold" | "unknown" {
  const normalized = title.toLowerCase();
  if (/raises?|increases?|hikes?/.test(normalized)) return "hike";
  if (/cuts?|lowers?|reduces?/.test(normalized)) return "cut";
  if (/maintains?|holds?|keeps?/.test(normalized)) return "hold";
  return "unknown";
}

function looksLikeRateDecision(item: FeedItem): boolean {
  const haystack = `${item.title} ${item.description}`.toLowerCase();
  return /(policy rate|overnight rate|interest rate)/.test(haystack)
    && /(bank of canada|target|rate)/.test(haystack);
}

function looksLikeUpcomingDecision(item: FeedItem): boolean {
  const haystack = `${item.title} ${item.description}`.toLowerCase();
  return /interest rate announcement|policy rate announcement/.test(haystack);
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "CallingAgent/1.0 market-intelligence",
      Accept: "application/rss+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5",
    },
  });
  if (!response.ok) throw new Error(`Bank of Canada request failed (${response.status})`);
  return response.text();
}

async function fetchCurrentRate() {
  const response = await fetch(RATE_SERIES_URL, {
    headers: { "User-Agent": "CallingAgent/1.0 market-intelligence", Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Bank of Canada Valet request failed (${response.status})`);
  const payload = await response.json() as any;
  const observations = Array.isArray(payload?.observations) ? payload.observations : [];
  const valid = observations
    .map((row: any) => ({
      date: String(row?.d ?? ""),
      value: Number(row?.V39079?.v),
    }))
    .filter((row: { date: string; value: number }) => row.date && Number.isFinite(row.value));

  const latest = valid.at(-1) ?? null;
  if (!latest) return { value: null, effectiveDate: null, previousValue: null, changeBps: null };

  const previousDifferent = [...valid].reverse().find((row) => row.value !== latest.value) ?? null;
  const previousValue = previousDifferent?.value ?? latest.value;
  return {
    value: latest.value,
    effectiveDate: latest.date,
    previousValue,
    changeBps: Math.round((latest.value - previousValue) * 100),
  };
}

router.get("/market-intelligence/boc", async (req, res) => {
  try {
    const [rate, pressXml, upcomingXml] = await Promise.all([
      fetchCurrentRate(),
      fetchText(PRESS_FEED_URL),
      fetchText(UPCOMING_FEED_URL),
    ]);

    const announcements = parseFeed(pressXml).filter(looksLikeRateDecision).slice(0, 8);
    const latestDecision = announcements[0] ?? null;
    const upcoming = parseFeed(upcomingXml).filter(looksLikeUpcomingDecision);
    const nextDecision = upcoming
      .filter((item) => !item.publishedAt || new Date(item.publishedAt).getTime() >= Date.now() - 86_400_000)
      .sort((a, b) => {
        const av = a.publishedAt ? new Date(a.publishedAt).getTime() : Number.MAX_SAFE_INTEGER;
        const bv = b.publishedAt ? new Date(b.publishedAt).getTime() : Number.MAX_SAFE_INTEGER;
        return av - bv;
      })[0] ?? null;

    res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=900");
    res.json({
      source: {
        name: "Bank of Canada",
        policyRateUrl: "https://www.bankofcanada.ca/core-functions/monetary-policy/key-interest-rate/",
        pressFeedUrl: PRESS_FEED_URL,
        upcomingFeedUrl: UPCOMING_FEED_URL,
      },
      rate,
      latestDecision: latestDecision ? { ...latestDecision, direction: classifyDecision(latestDecision.title) } : null,
      nextDecision,
      announcements,
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    req?.log?.error?.({ err: error }, "market intelligence fetch failed");
    res.status(502).json({ error: "Bank of Canada market data is temporarily unavailable." });
  }
});

export default router;
