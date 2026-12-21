"""Send alert files from alerts-to-send/ to Telegram (used on GitHub Actions).

Reads TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID from the environment (GitHub secrets), never from files.
Each alert: prefix + report (split into chunks under 3,800 characters) + DexScreener link,
then one message with only the mint address. Sent files move to alerts-sent/.
WATCH files (watch-*.txt) are sent as a short message without the 80+ heading.
Base / BNB Chain files carry the chain before the address (watch-base-0x….txt, bsc-0x….txt); others are Solana.
Usage: python3 scripts/send-alerts.py [--warn "text"]
"""
import json, os, pathlib, sys, time, urllib.parse, urllib.request

TOKEN = os.environ.get('TELEGRAM_BOT_TOKEN', '').strip()
CHAT = os.environ.get('TELEGRAM_CHAT_ID', '').strip()
PREFIX = ('🚨 COIN SCORED 80+ — no red flags found by these checks, but nothing is guaranteed; '
          'most new coins fail. Your decision.')
LIMIT = 3800


def send(text: str) -> None:
    data = urllib.parse.urlencode({'chat_id': CHAT, 'text': text, 'disable_web_page_preview': 'true'}).encode()
    for attempt in range(4):
        try:
            with urllib.request.urlopen(f'https://api.telegram.org/bot{TOKEN}/sendMessage', data, timeout=30) as r:
                if json.load(r).get('ok'):
                    time.sleep(1)
                    return
        except Exception as e:  # retry with backoff; the token is never printed
            print(f'telegram send failed (attempt {attempt + 1}): {type(e).__name__}')
        time.sleep(2 ** attempt * 2)
    raise SystemExit('telegram send failed after retries')


def chunks(text: str):
    """Split on the report's natural break first, then on line boundaries."""
    parts, cut = [], text.find('POTENTIAL UPSIDE')
    pieces = [text[:cut], text[cut:]] if cut > 0 else [text]
    for piece in pieces:
        cur = ''
        for line in piece.splitlines(keepends=True):
            if len(cur) + len(line) > LIMIT:
                parts.append(cur)
                cur = ''
            cur += line
        if cur.strip():
            parts.append(cur)
    return parts


def main() -> None:
    if not TOKEN or not CHAT:
        raise SystemExit('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set')
    if len(sys.argv) > 2 and sys.argv[1] == '--hello':
        send(sys.argv[2])
        return
    if len(sys.argv) > 2 and sys.argv[1] == '--warn':
        send('⚠️ SCANNER WARNING: ' + sys.argv[2])
        return
    out, done = pathlib.Path('alerts-to-send'), pathlib.Path('alerts-sent')
    done.mkdir(exist_ok=True)
    for f in sorted(out.glob('*.txt')):
        parts_ = f.stem.split('-')
        mint = parts_[-1]
        chain = parts_[-2] if len(parts_) > 1 and parts_[-2] in ('base', 'bsc') else 'solana'
        link = f'DexScreener: https://dexscreener.com/{chain}/{mint}'
        if f.name.startswith('watch-'):  # short WATCH message (score 50+, security PASS): no 80+ heading
            text = f.read_text(encoding='utf-8').strip()
            for p in chunks(text):
                send(p.strip())
            send(link)
            send(mint)
            f.rename(done / f.name)
            print(f'sent {f.name}')
            continue
        parts = chunks(f.read_text(encoding='utf-8'))
        n = len(parts)
        for i, p in enumerate(parts, 1):
            head = (PREFIX + '\n\n' if i == 1 else '') + (f'({i}/{n})\n' if n > 1 else '')
            tail = f'\n\n{link}' if i == n else ''
            send(head + p.strip() + tail)
        send(mint)
        f.rename(done / f.name)
        print(f'sent {f.name}')


main()
