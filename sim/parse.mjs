// Read the King Registration entry list HTML and return one row per player.
export function parseEntryList(html) {
  const decode = (s) => s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));

  const strip = (s) => s.replace(/^[A-Z]{2}[A-Z0-9]{2,4}\s+/, '').trim();
  const out = [];
  for (const chunk of html.split(/<tr\b/i).slice(1)) {
    const row = chunk.split(/<\/tr>/i)[0];
    const tds = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map((m) => decode(m[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim());
    if (tds.length < 8) continue;
    const sectionIdx = tds.findIndex((t) => /^(Kindergarten|\d+(st|nd|rd|th) Grade)$/i.test(t));
    if (sectionIdx < 0) continue;
    const [last, ...rest] = tds[1].split(',');
    out.push({
      name: [rest.join(',').trim(), last.trim()].filter(Boolean).join(' '),
      rating: /^\d+$/.test(tds[2]) ? Number(tds[2]) : '',
      uscf: /^\d+$/.test(tds[3]) ? tds[3] : '',
      state: tds[4] || '',
      section: tds[sectionIdx],
      byes: tds[sectionIdx + 1] || '',
      school: strip(tds[sectionIdx + 2] || ''),
    });
  }
  return out;
}

export const sectionSlug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
