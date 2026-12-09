#!/usr/bin/env python3
"""Lädt die Tierfotos für data/animals.json von Wikimedia Commons und trägt Urheber und Lizenz ein.

Jedes Tier mit photo.page (Link auf die Commons-Dateiseite) bekommt:
  img/animals/<id>.webp    (max. 960 px breit, für das Tier-Blatt)
  img/animals/<id>-s.webp  (216 x 162, Vorschau in der Liste)
Urheber, Lizenz und Lizenz-Link kommen frisch aus der Commons-API. Erlaubt sind nur
gemeinfreie Bilder, CC0, CC BY und CC BY-SA – alles andere wird übersprungen und gemeldet.

Aufruf:  python3 tools/fetch-animal-photos.py [--only id,id] [--missing]
Braucht: Python 3 mit Pillow (pip install pillow)
"""
import html
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from PIL import Image, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data', 'animals.json')
OUT = os.path.join(ROOT, 'img', 'animals')
UA = 'animal-guide-builder/1.0 (static fan app build script)'
API = 'https://commons.wikimedia.org/w/api.php'
FREE = re.compile(r'^(public domain|pd\b.*|cc0.*|cc by(-sa)? ?\d(\.\d)?.*|cc by(-sa)?)$', re.I)
WIDTH = 960  # Standardgröße der Commons-Vorschaubilder


def get(url, tries=8):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (429, 503) and i < tries - 1:
                time.sleep(6 * (i + 1))
                continue
            raise
        except OSError:
            if i < tries - 1:
                time.sleep(5)
                continue
            raise


def clean(t):
    t = re.sub(r'<[^>]+>', '', t or '')
    return re.sub(r'\s+', ' ', html.unescape(t)).strip()


def title_from_page(url):
    m = re.match(r'^https://commons\.wikimedia\.org/wiki/(File:.+)$', url or '')
    if not m:
        raise ValueError(f'keine Commons-Dateiseite: {url}')
    return urllib.parse.unquote(m.group(1)).replace('_', ' ')


def info(title):
    q = urllib.parse.urlencode({'action': 'query', 'prop': 'imageinfo', 'iiprop': 'url|size|extmetadata',
                                'iiurlwidth': WIDTH, 'format': 'json', 'titles': title})
    d = json.loads(get(f'{API}?{q}'))
    page = next(iter(d['query']['pages'].values()))
    if 'imageinfo' not in page:
        raise RuntimeError(f'nicht gefunden: {title}')
    ii = page['imageinfo'][0]
    md = ii.get('extmetadata', {})
    v = lambda k: md.get(k, {}).get('value', '')
    return {
        'thumburl': (ii.get('thumburl') or ii['url']).split('?')[0], 'page': ii['descriptionurl'],
        'license': clean(v('LicenseShortName')), 'licenseUrl': re.sub(r'^http://', 'https://', clean(v('LicenseUrl'))),
        'author': clean(v('Artist')) or clean(v('Credit')),
    }


def main():
    only = set(sys.argv[sys.argv.index('--only') + 1].split(',')) if '--only' in sys.argv else None
    missing = '--missing' in sys.argv
    data = json.load(open(DATA, encoding='utf-8'))
    os.makedirs(OUT, exist_ok=True)
    problems = []
    for a in data['animals']:
        p = a.get('photo')
        if not p or not p.get('page') or (only and a['id'] not in only):
            continue
        if missing and os.path.exists(os.path.join(OUT, f"{a['id']}.webp")) and p.get('author'):
            continue
        try:
            title = title_from_page(p['page'])
            meta = info(title)
            time.sleep(1.2)
            lic = meta['license']
            if not FREE.match(lic) or re.search(r'\b(NC|ND)\b', lic):
                problems.append(f"{a['id']}: Lizenz nicht frei: {lic!r} ({title})")
                continue
            im = Image.open(io.BytesIO(get(meta['thumburl'])))
            time.sleep(1.2)
            im = ImageOps.exif_transpose(im).convert('RGB')
            if im.width > WIDTH:
                im = im.resize((WIDTH, round(im.height * WIDTH / im.width)), Image.LANCZOS)
            if im.height > im.width * 1.25:  # sehr hohe Bilder mittig auf 4:5 begrenzen
                hh = round(im.width * 1.25)
                top = (im.height - hh) // 2
                im = im.crop((0, top, im.width, top + hh))
            im.save(os.path.join(OUT, f"{a['id']}.webp"), 'WEBP', quality=74, method=6)
            ImageOps.fit(im, (216, 162), Image.LANCZOS).save(os.path.join(OUT, f"{a['id']}-s.webp"), 'WEBP', quality=72, method=6)
            author = meta['author'] or 'unbekannt'
            if len(author) > 110:
                author = author[:107].rstrip() + '…'
            p.update({'src': f"img/animals/{a['id']}.webp", 'thumb': f"img/animals/{a['id']}-s.webp", 'w': im.width, 'h': im.height,
                      'author': author, 'license': lic, 'licenseUrl': meta['licenseUrl'], 'page': meta['page']})
            print(f"ok {a['id']}: {lic} · {author[:50]}", file=sys.stderr)
        except Exception as e:  # weiter mit dem nächsten Tier, am Ende melden
            problems.append(f"{a['id']}: {e}")
    with open(DATA, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write('\n')
    for x in problems:
        print('PROBLEM', x, file=sys.stderr)
    sys.exit(1 if problems else 0)


main()
